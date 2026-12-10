#![allow(unsafe_code)]
#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss
)]

use std::collections::{HashMap, VecDeque};
use std::ffi::{CStr, c_char, c_void};
use std::fs::{File, OpenOptions};
use std::os::fd::AsRawFd;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use crate::macos_helpers::{
    WindowCandidateRank, ax_window_match_distance, cg_rect_to_screen_rect, cocoa_rect_to_top_left,
    compare_window_candidates, extract_composer_raw_name, is_ax_ancestor_stop_role,
    is_electron_candidate, is_macos_composer_element, is_macos_draft_hero_ancestor,
    is_skippable_ax_leaf_role, is_t3_macos_process, sanitize_lock_name, select_composer_card_rect,
    should_exclude_macos_composer, top_left_rect_to_cocoa,
};
use crate::model::{PointerAndEscapeState, ScreenRect};

type CFAllocatorRef = *const c_void;
type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type CFArrayRef = *const c_void;
type CFDictionaryRef = *const c_void;
type CFNumberRef = *const c_void;
type CFBooleanRef = *const c_void;
type AXUIElementRef = *const c_void;
type CFTypeID = usize;
type CFIndex = isize;
type CFStringEncoding = u32;
type CFNumberType = isize;
type CGDirectDisplayID = u32;
type CGWindowID = u32;
type CGWindowListOption = u32;
type AXError = i32;

const CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;
const CF_NUMBER_SINT32_TYPE: CFNumberType = 3;
const CF_NUMBER_FLOAT64_TYPE: CFNumberType = 6;

const CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: CGWindowListOption = 1 << 0;
const CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: CGWindowListOption = 1 << 4;
const CG_NULL_WINDOW_ID: CGWindowID = 0;

const CG_EVENT_SOURCE_COMBINED_SESSION: i32 = 0;
const CG_MOUSE_BUTTON_LEFT: u32 = 0;
const CG_MOUSE_BUTTON_RIGHT: u32 = 1;
const CG_MOUSE_BUTTON_CENTER: u32 = 2;
const VK_ESCAPE_MAC: u16 = 53;

const AX_ERROR_SUCCESS: AXError = 0;
const AX_VALUE_TYPE_CGPOINT: i32 = 1;
const AX_VALUE_TYPE_CGSIZE: i32 = 2;
const AX_MESSAGING_TIMEOUT_SECS: f32 = 0.5;

const NS_NORMAL_WINDOW_LEVEL: isize = 0;
const NS_FLOATING_WINDOW_LEVEL: isize = 3;
const NS_STATUS_WINDOW_LEVEL: isize = 25;
const NS_WINDOW_ABOVE: isize = 1;

// CanJoinAllSpaces (1<<0) | Stationary (1<<4) | IgnoresCycle (1<<6) | FullScreenAuxiliary (1<<8)
const OVERLAY_COLLECTION_BEHAVIOR: usize = (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8);

const SINGLE_INSTANCE_WAIT: Duration = Duration::from_millis(1_200);
const SINGLE_INSTANCE_RETRY_SLICE: Duration = Duration::from_millis(50);

const MAX_AX_DEPTH: usize = 48;
const MAX_AX_NODES: usize = 4_000;
const MAX_COMPOSER_ANCESTORS: usize = 12;

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
struct CGSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

#[repr(C)]
struct OpaqueStatic {
    _private: [u8; 0],
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFBooleanTrue: CFBooleanRef;
    static kCFTypeDictionaryKeyCallBacks: OpaqueStatic;
    static kCFTypeDictionaryValueCallBacks: OpaqueStatic;

    fn CFRelease(cf: CFTypeRef);
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
    fn CFStringGetTypeID() -> CFTypeID;
    fn CFArrayGetTypeID() -> CFTypeID;
    fn CFDictionaryGetTypeID() -> CFTypeID;
    fn CFNumberGetTypeID() -> CFTypeID;
    fn CFBooleanGetTypeID() -> CFTypeID;

    fn CFStringCreateWithBytes(
        alloc: CFAllocatorRef,
        bytes: *const u8,
        num_bytes: CFIndex,
        encoding: CFStringEncoding,
        is_external_representation: u8,
    ) -> CFStringRef;
    fn CFStringGetLength(the_string: CFStringRef) -> CFIndex;
    fn CFStringGetMaximumSizeForEncoding(length: CFIndex, encoding: CFStringEncoding) -> CFIndex;
    fn CFStringGetCString(
        the_string: CFStringRef,
        buffer: *mut c_char,
        buffer_size: CFIndex,
        encoding: CFStringEncoding,
    ) -> u8;

    fn CFArrayGetCount(the_array: CFArrayRef) -> CFIndex;
    fn CFArrayGetValueAtIndex(the_array: CFArrayRef, idx: CFIndex) -> *const c_void;

    fn CFDictionaryCreate(
        allocator: CFAllocatorRef,
        keys: *const *const c_void,
        values: *const *const c_void,
        num_values: CFIndex,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFDictionaryRef;
    fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: *const c_void) -> *const c_void;

    fn CFNumberGetValue(number: CFNumberRef, the_type: CFNumberType, value_ptr: *mut c_void) -> u8;
    fn CFBooleanGetValue(boolean: CFBooleanRef) -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    static kCGWindowNumber: CFStringRef;
    static kCGWindowOwnerPID: CFStringRef;
    static kCGWindowOwnerName: CFStringRef;
    static kCGWindowName: CFStringRef;
    static kCGWindowBounds: CFStringRef;
    static kCGWindowLayer: CFStringRef;
    static kCGWindowIsOnscreen: CFStringRef;
    static kCGWindowAlpha: CFStringRef;

    fn CGMainDisplayID() -> CGDirectDisplayID;
    fn CGDisplayBounds(display: CGDirectDisplayID) -> CGRect;
    fn CGWindowListCopyWindowInfo(
        option: CGWindowListOption,
        relative_to_window: CGWindowID,
    ) -> CFArrayRef;
    fn CGRectMakeWithDictionaryRepresentation(dict: CFDictionaryRef, rect: *mut CGRect) -> bool;

    fn CGEventCreate(source: *const c_void) -> CFTypeRef;
    fn CGEventGetLocation(event: CFTypeRef) -> CGPoint;
    fn CGEventSourceButtonState(state_id: i32, button: u32) -> bool;
    fn CGEventSourceKeyState(state_id: i32, key: u16) -> bool;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    static kAXTrustedCheckOptionPrompt: CFStringRef;

    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> AXError;
    fn AXUIElementSetAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: CFTypeRef,
    ) -> AXError;
    fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, timeout_in_seconds: f32) -> AXError;
    fn AXUIElementGetTypeID() -> CFTypeID;
    fn AXValueGetTypeID() -> CFTypeID;
    fn AXValueGetValue(value: CFTypeRef, the_type: i32, value_ptr: *mut c_void) -> bool;
}

#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {}

#[link(name = "objc")]
unsafe extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend();
    #[cfg(target_arch = "x86_64")]
    fn objc_msgSend_stret();
    fn objc_autoreleasePoolPush() -> *mut c_void;
    fn objc_autoreleasePoolPop(pool: *mut c_void);
}

static ACCESSIBILITY_PROMPTED: AtomicBool = AtomicBool::new(false);
static FOCUSED_OVERLAY_HWND: AtomicU64 = AtomicU64::new(0);
static TRACKER_WAKE: OnceLock<(Mutex<bool>, Condvar)> = OnceLock::new();
static OVERLAY_WINDOW_NUMBERS: OnceLock<Mutex<Vec<(u64, u32)>>> = OnceLock::new();

fn tracker_wake_pair() -> &'static (Mutex<bool>, Condvar) {
    TRACKER_WAKE.get_or_init(|| (Mutex::new(false), Condvar::new()))
}

fn overlay_window_registry() -> &'static Mutex<Vec<(u64, u32)>> {
    OVERLAY_WINDOW_NUMBERS.get_or_init(|| Mutex::new(Vec::new()))
}

fn record_overlay_window_number(ns_window_id: u64, window_number: isize) {
    let Ok(cg_id) = u32::try_from(window_number) else {
        return;
    };
    if ns_window_id == 0 || cg_id == 0 {
        return;
    }
    let mut reg = overlay_window_registry()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(entry) = reg.iter_mut().find(|(ptr, _)| *ptr == ns_window_id) {
        entry.1 = cg_id;
    } else {
        reg.push((ns_window_id, cg_id));
    }
}

fn lookup_overlay_by_cg_id(cg_id: u32) -> Option<u64> {
    if cg_id == 0 {
        return None;
    }
    let reg = overlay_window_registry()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    reg.iter()
        .find_map(|&(ptr, num)| (num == cg_id).then_some(ptr))
}

/// Owned `CoreFoundation` object wrapper that calls `CFRelease` on drop.
struct CfOwned(CFTypeRef);

impl CfOwned {
    fn new(ptr: CFTypeRef) -> Option<Self> {
        (!ptr.is_null()).then_some(Self(ptr))
    }

    fn retained(ptr: CFTypeRef) -> Option<Self> {
        if ptr.is_null() {
            return None;
        }
        // SAFETY: Caller passes a valid non-null CFTypeRef; CFRetain balances CFRelease on drop.
        let retained = unsafe { CFRetain(ptr) };
        Self::new(retained)
    }

    fn as_ptr(&self) -> CFTypeRef {
        self.0
    }
}

impl Drop for CfOwned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: Releases the owned CoreFoundation reference held by this wrapper.
            unsafe { CFRelease(self.0) };
        }
    }
}

/// Scoped Objective-C autorelease pool guard so helper calls never leak autoreleased objects.
struct AutoreleasePool(*mut c_void);

impl AutoreleasePool {
    fn new() -> Self {
        // SAFETY: Pushes an autorelease pool frame matched by pop in Drop.
        Self(unsafe { objc_autoreleasePoolPush() })
    }
}

impl Drop for AutoreleasePool {
    fn drop(&mut self) {
        // SAFETY: Pops the matching autorelease pool frame pushed in Self::new.
        unsafe { objc_autoreleasePoolPop(self.0) };
    }
}

/// POSIX `flock`-backed single-instance lock file held for the lifetime of the desktop process.
pub struct SingleInstanceGuard {
    _file: File,
}

/// Acquires a per-user `flock` lock file in `$TMPDIR` so two `ContextHUD` instances never collide.
///
/// Retries briefly if a previous instance is mid-shutdown during restart.
pub fn acquire_single_instance(name: &str) -> Option<SingleInstanceGuard> {
    let lock_path = std::env::temp_dir().join(format!("{}.lock", sanitize_lock_name(name)));
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .ok()?;
    let fd = file.as_raw_fd();
    let deadline = Instant::now() + SINGLE_INSTANCE_WAIT;
    loop {
        // SAFETY: Standard non-blocking exclusive advisory flock on our owned file descriptor.
        let rc = unsafe { libc::flock(fd, libc::LOCK_EX | libc::LOCK_NB) };
        if rc == 0 {
            return Some(SingleInstanceGuard { _file: file });
        }
        if Instant::now() >= deadline {
            return None;
        }
        thread::sleep(SINGLE_INSTANCE_RETRY_SLICE);
    }
}

/// Wakes a sleeping macOS tracker wait loop immediately during shutdown.
pub fn wake_tracker_thread() {
    let (lock, cvar) = tracker_wake_pair();
    let mut woken = lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    *woken = true;
    cvar.notify_all();
}

/// Sleeps until `timeout` elapses or [`wake_tracker_thread`] signals shutdown.
pub fn wait_or_wake(timeout: Duration) {
    let (lock, cvar) = tracker_wake_pair();
    let mut woken = lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if *woken {
        *woken = false;
        return;
    }
    let (mut guard, _) = cvar
        .wait_timeout(woken, timeout)
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    *guard = false;
}

/// Returns `true` if `ContextHUD` currently holds macOS Accessibility permission.
#[must_use]
pub fn accessibility_trusted() -> bool {
    // SAFETY: Standard passive ApplicationServices permission check.
    unsafe { AXIsProcessTrusted() }
}

/// Checks macOS Accessibility permission, triggering macOS's standard system prompt at most once
/// per launch when untrusted.
#[must_use]
pub fn check_or_prompt_accessibility_once() -> bool {
    if accessibility_trusted() {
        return true;
    }
    if ACCESSIBILITY_PROMPTED.swap(true, Ordering::AcqRel) {
        return false;
    }
    // SAFETY: Builds a 1-entry CFDictionary { kAXTrustedCheckOptionPrompt: kCFBooleanTrue }
    // and releases it immediately via CfOwned.
    unsafe {
        let key: *const c_void = kAXTrustedCheckOptionPrompt;
        let val: *const c_void = kCFBooleanTrue;
        let dict_ptr = CFDictionaryCreate(
            ptr::null(),
            &raw const key,
            &raw const val,
            1,
            (&raw const kCFTypeDictionaryKeyCallBacks).cast::<c_void>(),
            (&raw const kCFTypeDictionaryValueCallBacks).cast::<c_void>(),
        );
        let Some(dict) = CfOwned::new(dict_ptr) else {
            return AXIsProcessTrusted();
        };
        AXIsProcessTrustedWithOptions(dict.as_ptr())
    }
}

/// Opens macOS System Settings directly to Privacy & Security -> Accessibility.
///
/// # Errors
/// Returns an error if the system `open` command fails to launch.
pub fn open_accessibility_settings() -> Result<(), String> {
    std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("Failed to open Accessibility settings: {err}"))
}

#[derive(Debug, Clone)]
pub struct RawWindow {
    pub window_id: u64,
    pub pid: u32,
    pub title: String,
    pub rect: ScreenRect,
    pub visible: bool,
    pub foreground: bool,
}

#[derive(Debug, Clone)]
pub struct RawComposer {
    pub raw_name: String,
    pub card_rect: ScreenRect,
    pub input_rect: ScreenRect,
    pub dpi_scale: f64,
}

struct ParsedCgWindow {
    cg_id: CGWindowID,
    pid: u32,
    bounds: ScreenRect,
    is_onscreen: bool,
    owner_name: String,
    cg_title: String,
}

fn parse_normal_cg_window(dict: CFDictionaryRef) -> Option<ParsedCgWindow> {
    if dict.is_null() {
        return None;
    }
    // SAFETY: Standard CoreGraphics dictionary key constants.
    let (layer, alpha, bounds, cg_id, pid, is_onscreen, owner_name, cg_title) = unsafe {
        (
            cf_dict_i32(dict, kCGWindowLayer).unwrap_or(-1),
            cf_dict_f64(dict, kCGWindowAlpha).unwrap_or(1.0),
            cf_dict_rect(dict, kCGWindowBounds)?,
            cf_dict_i32(dict, kCGWindowNumber)
                .and_then(|v| u32::try_from(v).ok())
                .filter(|&v| v != 0)?,
            cf_dict_i32(dict, kCGWindowOwnerPID)
                .and_then(|v| u32::try_from(v).ok())
                .filter(|&v| v != 0)?,
            cf_dict_bool(dict, kCGWindowIsOnscreen).unwrap_or(true),
            cf_dict_string(dict, kCGWindowOwnerName).unwrap_or_default(),
            cf_dict_string(dict, kCGWindowName).unwrap_or_default(),
        )
    };
    if layer != 0 || alpha <= 0.0 {
        return None;
    }
    Some(ParsedCgWindow {
        cg_id,
        pid,
        bounds,
        is_onscreen,
        owner_name,
        cg_title,
    })
}

fn copy_onscreen_window_list() -> Option<CfOwned> {
    // SAFETY: Standard CoreGraphics on-screen window list query.
    let list_ptr = unsafe {
        CGWindowListCopyWindowInfo(
            CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
            CG_NULL_WINDOW_ID,
        )
    };
    CfOwned::new(list_ptr)
}

/// Discovers the best visible T3 Code window on macOS via `CGWindowListCopyWindowInfo` +
/// `NSRunningApplication` metadata (with optional `AXTitle` enrichment when trusted).
pub fn find_t3_window(ax_trusted: bool) -> Option<RawWindow> {
    let _pool = AutoreleasePool::new();
    let list = copy_onscreen_window_list()?;
    let own_pid = std::process::id();
    let count = unsafe { CFArrayGetCount(list.as_ptr()) };

    let mut frontmost_normal_cg_id: CGWindowID = 0;
    let mut app_meta_cache: HashMap<u32, (Option<String>, Option<String>)> = HashMap::new();
    let mut candidates: Vec<RawWindow> = Vec::new();

    for idx in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(list.as_ptr(), idx) };
        let Some(entry) = parse_normal_cg_window(dict) else {
            continue;
        };
        if frontmost_normal_cg_id == 0 && entry.bounds.width > 40 && entry.bounds.height > 40 {
            frontmost_normal_cg_id = entry.cg_id;
        }
        if entry.pid == own_pid || entry.bounds.width <= 200 || entry.bounds.height <= 200 {
            continue;
        }

        let (bundle_id, localized_name) = app_meta_cache
            .entry(entry.pid)
            .or_insert_with(|| lookup_running_app_meta(entry.pid))
            .clone();

        if let Some(candidate) = evaluate_t3_candidate(
            &entry,
            bundle_id.as_deref(),
            localized_name.as_deref(),
            frontmost_normal_cg_id,
            ax_trusted,
        ) {
            candidates.push(candidate);
        }
    }

    candidates.sort_by(|a, b| {
        compare_window_candidates(
            WindowCandidateRank {
                foreground: a.foreground,
                visible: a.visible,
                rect: a.rect,
            },
            WindowCandidateRank {
                foreground: b.foreground,
                visible: b.visible,
                rect: b.rect,
            },
        )
    });
    candidates.into_iter().next()
}

fn evaluate_t3_candidate(
    entry: &ParsedCgWindow,
    bundle_id: Option<&str>,
    localized_name: Option<&str>,
    frontmost_normal_cg_id: CGWindowID,
    ax_trusted: bool,
) -> Option<RawWindow> {
    let mut resolved_title = entry.cg_title.clone();
    let mut matched = is_t3_macos_process(
        bundle_id,
        &entry.owner_name,
        localized_name,
        &resolved_title,
    );

    // When Screen Recording permission is not granted, macOS redacts kCGWindowName;
    // check AXTitle for Electron dev processes once Accessibility permission is available.
    if !matched
        && ax_trusted
        && resolved_title.is_empty()
        && is_electron_candidate(&entry.owner_name, localized_name)
        && let Some(ax_title) = read_ax_window_title(entry.pid, entry.bounds)
    {
        resolved_title = ax_title;
        matched = is_t3_macos_process(
            bundle_id,
            &entry.owner_name,
            localized_name,
            &resolved_title,
        );
    }

    if !matched {
        return None;
    }

    if resolved_title.is_empty()
        && ax_trusted
        && let Some(ax_title) = read_ax_window_title(entry.pid, entry.bounds)
    {
        resolved_title = ax_title;
    }

    Some(RawWindow {
        window_id: u64::from(entry.cg_id),
        pid: entry.pid,
        title: resolved_title,
        rect: entry.bounds,
        visible: entry.is_onscreen && entry.bounds.is_valid(),
        foreground: entry.cg_id == frontmost_normal_cg_id,
    })
}

/// Fast-path refresh for an already tracked `CGWindowID` without re-checking app metadata.
pub fn read_window_state(target_cg_id: u64, ax_trusted: bool) -> Option<RawWindow> {
    let target_id = u32::try_from(target_cg_id).ok().filter(|&v| v != 0)?;
    let list = copy_onscreen_window_list()?;
    let count = unsafe { CFArrayGetCount(list.as_ptr()) };
    let mut frontmost_normal_cg_id: CGWindowID = 0;

    for idx in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(list.as_ptr(), idx) };
        let Some(entry) = parse_normal_cg_window(dict) else {
            continue;
        };
        if frontmost_normal_cg_id == 0 && entry.bounds.width > 40 && entry.bounds.height > 40 {
            frontmost_normal_cg_id = entry.cg_id;
        }
        if entry.cg_id != target_id {
            continue;
        }

        let mut title = entry.cg_title;
        if title.is_empty()
            && ax_trusted
            && let Some(ax_title) = read_ax_window_title(entry.pid, entry.bounds)
        {
            title = ax_title;
        }
        return Some(RawWindow {
            window_id: target_cg_id,
            pid: entry.pid,
            title,
            rect: entry.bounds,
            visible: entry.is_onscreen && entry.bounds.is_valid(),
            foreground: entry.cg_id == frontmost_normal_cg_id,
        });
    }
    None
}

/// Wakes Electron/Chromium's macOS Accessibility tree by asserting `AXManualAccessibility = true`
/// on T3 Code's application element (and on its visible window elements).
pub fn wake_chromium_accessibility(pid: u32) {
    let Some(app) = create_ax_application(pid) else {
        return;
    };
    set_ax_manual_accessibility(app.as_ptr());
    for window in copy_ax_windows(app.as_ptr()) {
        set_ax_manual_accessibility(window.as_ptr());
    }
}

/// Queries visible T3 Code composer elements inside `window_rect` via macOS Accessibility.
///
/// All rects on macOS are reported in top-left global display points (`dpi_scale = 1.0`),
/// matching Quartz/AX coordinates and 1:1 with CSS pixels in `WKWebView` on both 1x and 2x
/// Retina displays (including mixed-DPI multi-monitor setups).
pub fn query_composers(
    pid: u32,
    window_rect: ScreenRect,
    window_title: &str,
    wake_web_areas: bool,
) -> (Option<String>, Vec<RawComposer>) {
    let Some(app) = create_ax_application(pid) else {
        return (None, Vec::new());
    };
    let Some((ax_window, ax_window_title)) =
        find_matching_ax_window(app.as_ptr(), window_rect, window_title)
    else {
        return (None, Vec::new());
    };

    let effective_title = if ax_window_title.is_empty() {
        window_title
    } else {
        ax_window_title.as_str()
    };

    let mut results: Vec<RawComposer> = Vec::new();
    let mut seen_input_rects: Vec<ScreenRect> = Vec::new();
    let mut queue: VecDeque<(CfOwned, usize)> = VecDeque::new();
    queue.push_back((ax_window, 0));
    let mut visited = 0usize;

    while let Some((elem, depth)) = queue.pop_front() {
        if visited >= MAX_AX_NODES {
            break;
        }
        visited += 1;

        let role = copy_ax_string(elem.as_ptr(), "AXRole").unwrap_or_default();
        if depth > 0 && is_skippable_ax_leaf_role(&role) {
            continue;
        }

        if role == "AXWebArea" {
            let children = copy_ax_children(elem.as_ptr());
            if wake_web_areas || children.is_empty() {
                set_ax_manual_accessibility(elem.as_ptr());
            }
            if depth < MAX_AX_DEPTH {
                for child in children {
                    queue.push_back((child, depth + 1));
                }
            }
            continue;
        }

        if let Some(composer) =
            try_extract_composer(elem.as_ptr(), &role, window_rect, effective_title)
        {
            if !seen_input_rects.contains(&composer.input_rect) {
                seen_input_rects.push(composer.input_rect);
                results.push(composer);
            }
            continue;
        }

        if depth < MAX_AX_DEPTH {
            for child in copy_ax_children(elem.as_ptr()) {
                queue.push_back((child, depth + 1));
            }
        }
    }

    let resolved_title = (!ax_window_title.is_empty()).then_some(ax_window_title);
    (resolved_title, results)
}

fn try_extract_composer(
    element: AXUIElementRef,
    role: &str,
    window_rect: ScreenRect,
    effective_title: &str,
) -> Option<RawComposer> {
    let check_composer = role == "AXTextArea"
        || role == "AXTextField"
        || (role == "AXGroup"
            && copy_ax_string(element, "AXRoleDescription").is_some_and(|desc| {
                let lower = desc.to_ascii_lowercase();
                lower.contains("text") || lower.contains("edit")
            }));
    if !check_composer {
        return None;
    }

    let dom_classes = copy_ax_string_array(element, "AXDOMClassList");
    let title = copy_ax_string(element, "AXTitle").unwrap_or_default();
    let desc = copy_ax_string(element, "AXDescription").unwrap_or_default();
    let placeholder = copy_ax_string(element, "AXPlaceholderValue").unwrap_or_default();
    if !is_macos_composer_element(role, &dom_classes, &title, &desc, &placeholder) {
        return None;
    }

    let input_rect = read_ax_rect(element)?;
    if input_rect.width <= 20 || input_rect.height <= 10 || !input_rect.intersects(window_rect) {
        return None;
    }

    let ancestors = inspect_ax_ancestors(element, MAX_COMPOSER_ANCESTORS);
    let card_rect = select_composer_card_rect(input_rect, &ancestors.rects, window_rect);
    let raw_name = extract_composer_raw_name(&title, &desc, &placeholder, effective_title);
    if should_exclude_macos_composer(
        ancestors.is_draft_hero,
        &raw_name,
        effective_title,
        card_rect,
        window_rect,
    ) {
        return None;
    }
    Some(RawComposer {
        raw_name,
        card_rect,
        input_rect,
        dpi_scale: 1.0,
    })
}

/// Returns the foreground window handle: our focused overlay/popover `NSWindow*` if our own
/// popover currently holds keyboard focus, otherwise the frontmost normal-layer `CGWindowID`.
#[must_use]
pub fn foreground_window_id() -> u64 {
    let focused_overlay = FOCUSED_OVERLAY_HWND.load(Ordering::Acquire);
    let own_pid = std::process::id();
    let front_pid = frontmost_app_pid();
    if focused_overlay != 0 && front_pid == Some(own_pid) {
        return focused_overlay;
    }

    let Some(list) = copy_onscreen_window_list() else {
        return 0;
    };
    let count = unsafe { CFArrayGetCount(list.as_ptr()) };
    for idx in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(list.as_ptr(), idx) };
        if dict.is_null() {
            continue;
        }
        let alpha = cf_dict_f64(dict, unsafe { kCGWindowAlpha }).unwrap_or(1.0);
        if alpha <= 0.0 {
            continue;
        }
        let Some(cg_id) = cf_dict_i32(dict, unsafe { kCGWindowNumber })
            .and_then(|v| u32::try_from(v).ok())
            .filter(|&v| v != 0)
        else {
            continue;
        };
        if front_pid == Some(own_pid)
            && let Some(overlay_ptr) = lookup_overlay_by_cg_id(cg_id)
        {
            return overlay_ptr;
        }
        let layer = cf_dict_i32(dict, unsafe { kCGWindowLayer }).unwrap_or(-1);
        if layer != 0 {
            continue;
        }
        if let Some(bounds) = cf_dict_rect(dict, unsafe { kCGWindowBounds })
            && bounds.width > 40
            && bounds.height > 40
        {
            return u64::from(cg_id);
        }
    }
    0
}

/// Returns the current mouse cursor position in top-left global display points.
#[must_use]
pub fn cursor_screen_pos() -> Option<(i32, i32)> {
    // SAFETY: Creates a null CGEvent solely to query the instantaneous cursor coordinates.
    let event_ptr = unsafe { CGEventCreate(ptr::null()) };
    let event = CfOwned::new(event_ptr)?;
    let loc = unsafe { CGEventGetLocation(event.as_ptr()) };
    if !loc.x.is_finite() || !loc.y.is_finite() {
        return None;
    }
    Some((loc.x.round() as i32, loc.y.round() as i32))
}

/// Returns the usable monitor work area (excluding menu bar & Dock) in top-left global display
/// points and logical scale `1.0` for the screen containing `(x, y)`.
#[must_use]
pub fn monitor_work_area_and_dpi(x: i32, y: i32) -> (ScreenRect, f64) {
    let _pool = AutoreleasePool::new();
    let primary_height = primary_display_height();

    if let Some(work) = query_nsscreen_work_area(x, y, primary_height) {
        return (work, 1.0);
    }

    let main_bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
    (
        cg_rect_to_screen_rect(
            main_bounds.origin.x,
            main_bounds.origin.y,
            main_bounds.size.width,
            main_bounds.size.height,
        ),
        1.0,
    )
}

fn query_nsscreen_work_area(x: i32, y: i32, primary_height: f64) -> Option<ScreenRect> {
    // SAFETY: Queries [NSScreen screens] (main-thread AppKit call from tray popup placement).
    unsafe {
        let cls = objc_getClass(c"NSScreen".as_ptr());
        if cls.is_null() {
            return None;
        }
        let screens = msg_send_ptr(cls, sel_registerName(c"screens".as_ptr()));
        if screens.is_null() {
            return None;
        }
        let screens_cf = screens.cast_const();
        let count = CFArrayGetCount(screens_cf);
        let frame_sel = sel_registerName(c"frame".as_ptr());
        let visible_sel = sel_registerName(c"visibleFrame".as_ptr());
        let mut fallback: Option<ScreenRect> = None;

        for idx in 0..count {
            let screen = CFArrayGetValueAtIndex(screens_cf, idx).cast_mut();
            if screen.is_null() {
                continue;
            }
            let frame = msg_send_rect(screen, frame_sel);
            let visible = msg_send_rect(screen, visible_sel);
            let frame_tl = cocoa_rect_to_top_left(
                frame.origin.x,
                frame.origin.y,
                frame.size.width,
                frame.size.height,
                primary_height,
            );
            let visible_tl = cocoa_rect_to_top_left(
                visible.origin.x,
                visible.origin.y,
                visible.size.width,
                visible.size.height,
                primary_height,
            );
            if fallback.is_none() && visible_tl.is_valid() {
                fallback = Some(visible_tl);
            }
            if frame_tl.contains_point(x, y) && visible_tl.is_valid() {
                return Some(visible_tl);
            }
        }
        fallback
    }
}

/// Reads instantaneous mouse button / Escape press state and top-left cursor coordinates.
#[must_use]
pub fn read_pointer_and_escape_state() -> PointerAndEscapeState {
    // SAFETY: Thread-safe CoreGraphics event-source polling for mouse buttons and Escape key.
    unsafe {
        let left = CGEventSourceButtonState(CG_EVENT_SOURCE_COMBINED_SESSION, CG_MOUSE_BUTTON_LEFT);
        let right =
            CGEventSourceButtonState(CG_EVENT_SOURCE_COMBINED_SESSION, CG_MOUSE_BUTTON_RIGHT);
        let center =
            CGEventSourceButtonState(CG_EVENT_SOURCE_COMBINED_SESSION, CG_MOUSE_BUTTON_CENTER);
        let esc = CGEventSourceKeyState(CG_EVENT_SOURCE_COMBINED_SESSION, VK_ESCAPE_MAC);
        PointerAndEscapeState {
            any_mouse_down: left || right || center,
            escape_down: esc,
            cursor: cursor_screen_pos(),
        }
    }
}

/// Configures an overlay `NSWindow` for transparent, borderless, non-activating multi-Space display.
pub fn configure_overlay_window(overlay_ns_window: u64) {
    let _pool = AutoreleasePool::new();
    let Some(win) = u64_to_ns_window(overlay_ns_window) else {
        return;
    };
    configure_common_window(win, NS_FLOATING_WINDOW_LEVEL);
    let win_num = unsafe { msg_send_isize(win, sel_registerName(c"windowNumber".as_ptr())) };
    record_overlay_window_number(overlay_ns_window, win_num);
}

/// Temporarily enables or disables keyboard focus on an overlay `NSWindow` (used only for the
/// custom token cap text input inside the Settings popover).
pub fn set_overlay_focusable(overlay_ns_window: u64, focusable: bool) {
    let _pool = AutoreleasePool::new();
    let Some(win) = u64_to_ns_window(overlay_ns_window) else {
        return;
    };
    if focusable {
        FOCUSED_OVERLAY_HWND.store(overlay_ns_window, Ordering::Release);
        // SAFETY: Activates our Accessory app and focuses our own popover NSWindow on the main thread.
        unsafe {
            let ns_app_cls = objc_getClass(c"NSApplication".as_ptr());
            if !ns_app_cls.is_null() {
                let ns_app =
                    msg_send_ptr(ns_app_cls, sel_registerName(c"sharedApplication".as_ptr()));
                if !ns_app.is_null() {
                    msg_send_void_bool(
                        ns_app,
                        sel_registerName(c"activateIgnoringOtherApps:".as_ptr()),
                        1,
                    );
                }
            }
            msg_send_void_ptr(
                win,
                sel_registerName(c"makeKeyAndOrderFront:".as_ptr()),
                ptr::null_mut(),
            );
        }
    } else if FOCUSED_OVERLAY_HWND.load(Ordering::Acquire) == overlay_ns_window {
        FOCUSED_OVERLAY_HWND.store(0, Ordering::Release);
    }
}

/// Configures the custom dark tray popup `NSWindow` at `NSStatusWindowLevel`.
pub fn configure_tray_popup_window(popup_ns_window: u64) {
    let _pool = AutoreleasePool::new();
    let Some(win) = u64_to_ns_window(popup_ns_window) else {
        return;
    };
    configure_common_window(win, NS_STATUS_WINDOW_LEVEL);
    let win_num = unsafe { msg_send_isize(win, sel_registerName(c"windowNumber".as_ptr())) };
    record_overlay_window_number(popup_ns_window, win_num);
}

/// Positions and displays the custom tray popup `NSWindow` without stealing focus.
pub fn show_tray_popup_window(popup_ns_window: u64, rect: ScreenRect) {
    let _pool = AutoreleasePool::new();
    let Some(win) = u64_to_ns_window(popup_ns_window) else {
        return;
    };
    let primary_height = primary_display_height();
    let (x, y, w, h) = top_left_rect_to_cocoa(rect, primary_height);
    let frame = CGRect {
        origin: CGPoint { x, y },
        size: CGSize {
            width: w,
            height: h,
        },
    };
    // SAFETY: Updates frame, level, and non-activating order of our own tray popup NSWindow.
    unsafe {
        msg_send_void_isize(
            win,
            sel_registerName(c"setLevel:".as_ptr()),
            NS_STATUS_WINDOW_LEVEL,
        );
        msg_send_set_frame(
            win,
            sel_registerName(c"setFrame:display:".as_ptr()),
            frame,
            1,
        );
        msg_send_void_isize_isize(
            win,
            sel_registerName(c"orderWindow:relativeTo:".as_ptr()),
            NS_WINDOW_ABOVE,
            0,
        );
        let win_num = msg_send_isize(win, sel_registerName(c"windowNumber".as_ptr()));
        record_overlay_window_number(popup_ns_window, win_num);
    }
}

/// Positions an overlay `NSWindow` at `rect` (top-left global display points) and z-orders it
/// relative to T3 Code's `CGWindowID` without stealing focus.
pub fn sync_overlay_window(
    overlay_ns_window: u64,
    target_cg_window_id: u64,
    rect: ScreenRect,
    _all_overlay_hwnds: &[u64],
    promote_topmost: bool,
    raise_above_siblings: bool,
) {
    let _pool = AutoreleasePool::new();
    let Some(win) = u64_to_ns_window(overlay_ns_window) else {
        return;
    };
    let primary_height = primary_display_height();
    let (x, y, w, h) = top_left_rect_to_cocoa(rect, primary_height);
    let frame = CGRect {
        origin: CGPoint { x, y },
        size: CGSize {
            width: w,
            height: h,
        },
    };

    // SAFETY: Positions and z-orders our own NSWindow on the main UI thread.
    unsafe {
        msg_send_set_frame(
            win,
            sel_registerName(c"setFrame:display:".as_ptr()),
            frame,
            1,
        );
        if promote_topmost {
            let level = if raise_above_siblings {
                NS_FLOATING_WINDOW_LEVEL + 1
            } else {
                NS_FLOATING_WINDOW_LEVEL
            };
            msg_send_void_isize(win, sel_registerName(c"setLevel:".as_ptr()), level);
            msg_send_void_isize_isize(
                win,
                sel_registerName(c"orderWindow:relativeTo:".as_ptr()),
                NS_WINDOW_ABOVE,
                0,
            );
        } else {
            msg_send_void_isize(
                win,
                sel_registerName(c"setLevel:".as_ptr()),
                NS_NORMAL_WINDOW_LEVEL,
            );
            let relative_to = isize::try_from(target_cg_window_id).unwrap_or(0);
            if relative_to > 0 {
                msg_send_void_isize_isize(
                    win,
                    sel_registerName(c"orderWindow:relativeTo:".as_ptr()),
                    NS_WINDOW_ABOVE,
                    relative_to,
                );
            }
        }
        let win_num = msg_send_isize(win, sel_registerName(c"windowNumber".as_ptr()));
        record_overlay_window_number(overlay_ns_window, win_num);
    }
}

/// Drops level and orders out (hides) the overlay `NSWindow`.
pub fn hide_overlay_window(overlay_ns_window: u64) {
    let _pool = AutoreleasePool::new();
    if FOCUSED_OVERLAY_HWND.load(Ordering::Acquire) == overlay_ns_window {
        FOCUSED_OVERLAY_HWND.store(0, Ordering::Release);
    }
    let Some(win) = u64_to_ns_window(overlay_ns_window) else {
        return;
    };
    // SAFETY: Demotes and hides our own NSWindow on the main UI thread.
    unsafe {
        msg_send_void_isize(
            win,
            sel_registerName(c"setLevel:".as_ptr()),
            NS_NORMAL_WINDOW_LEVEL,
        );
        msg_send_void_ptr(
            win,
            sel_registerName(c"orderOut:".as_ptr()),
            ptr::null_mut(),
        );
    }
}

fn configure_common_window(win: *mut c_void, level: isize) {
    // SAFETY: Configures transparency, shadow, Space behavior, and level on our own NSWindow.
    unsafe {
        msg_send_void_bool(win, sel_registerName(c"setOpaque:".as_ptr()), 0);
        let color_cls = objc_getClass(c"NSColor".as_ptr());
        if !color_cls.is_null() {
            let clear = msg_send_ptr(color_cls, sel_registerName(c"clearColor".as_ptr()));
            if !clear.is_null() {
                msg_send_void_ptr(
                    win,
                    sel_registerName(c"setBackgroundColor:".as_ptr()),
                    clear,
                );
            }
        }
        msg_send_void_bool(win, sel_registerName(c"setHasShadow:".as_ptr()), 0);
        msg_send_void_bool(win, sel_registerName(c"setHidesOnDeactivate:".as_ptr()), 0);
        msg_send_void_bool(win, sel_registerName(c"setIgnoresMouseEvents:".as_ptr()), 0);
        msg_send_void_usize(
            win,
            sel_registerName(c"setCollectionBehavior:".as_ptr()),
            OVERLAY_COLLECTION_BEHAVIOR,
        );
        msg_send_void_isize(win, sel_registerName(c"setLevel:".as_ptr()), level);
    }
}

fn u64_to_ns_window(handle: u64) -> Option<*mut c_void> {
    let raw = usize::try_from(handle).ok().filter(|&v| v != 0)?;
    Some(raw as *mut c_void)
}

fn primary_display_height() -> f64 {
    // SAFETY: Standard CoreGraphics main display bounds query.
    let bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
    if bounds.size.height.is_finite() && bounds.size.height > 0.0 {
        bounds.size.height
    } else {
        1080.0
    }
}

fn frontmost_app_pid() -> Option<u32> {
    let _pool = AutoreleasePool::new();
    // SAFETY: Queries [[NSWorkspace sharedWorkspace] frontmostApplication].processIdentifier.
    unsafe {
        let ws_cls = objc_getClass(c"NSWorkspace".as_ptr());
        if ws_cls.is_null() {
            return None;
        }
        let ws = msg_send_ptr(ws_cls, sel_registerName(c"sharedWorkspace".as_ptr()));
        if ws.is_null() {
            return None;
        }
        let app = msg_send_ptr(ws, sel_registerName(c"frontmostApplication".as_ptr()));
        if app.is_null() {
            return None;
        }
        let pid = msg_send_i32(app, sel_registerName(c"processIdentifier".as_ptr()));
        u32::try_from(pid).ok().filter(|&v| v != 0)
    }
}

fn lookup_running_app_meta(pid: u32) -> (Option<String>, Option<String>) {
    let _pool = AutoreleasePool::new();
    let Ok(raw_pid) = i32::try_from(pid) else {
        return (None, None);
    };
    // SAFETY: Thread-safe NSRunningApplication lookup for process bundle ID and localized name.
    unsafe {
        let cls = objc_getClass(c"NSRunningApplication".as_ptr());
        if cls.is_null() {
            return (None, None);
        }
        let sel = sel_registerName(c"runningApplicationWithProcessIdentifier:".as_ptr());
        let app = msg_send_ptr_i32(cls, sel, raw_pid);
        if app.is_null() {
            return (None, None);
        }
        let bundle_cf = msg_send_ptr(app, sel_registerName(c"bundleIdentifier".as_ptr()));
        let loc_cf = msg_send_ptr(app, sel_registerName(c"localizedName".as_ptr()));
        (
            cf_string_to_rust(bundle_cf.cast_const()),
            cf_string_to_rust(loc_cf.cast_const()),
        )
    }
}

fn create_ax_application(pid: u32) -> Option<CfOwned> {
    let raw_pid = i32::try_from(pid).ok()?;
    // SAFETY: Creates an AXUIElementRef for the target PID and sets a short IPC timeout.
    unsafe {
        let elem = CfOwned::new(AXUIElementCreateApplication(raw_pid))?;
        let _ = AXUIElementSetMessagingTimeout(elem.as_ptr(), AX_MESSAGING_TIMEOUT_SECS);
        Some(elem)
    }
}

fn set_ax_manual_accessibility(element: AXUIElementRef) {
    let Some(attr) = cf_string_from_str("AXManualAccessibility") else {
        return;
    };
    // SAFETY: Passive Electron/Chromium accessibility wake-up attribute.
    unsafe {
        let _ = AXUIElementSetAttributeValue(element, attr.as_ptr(), kCFBooleanTrue);
    }
}

fn copy_ax_attribute(element: AXUIElementRef, attr_name: &str) -> Option<CfOwned> {
    let attr = cf_string_from_str(attr_name)?;
    let mut out: CFTypeRef = ptr::null();
    // SAFETY: Standard AXUIElementCopyAttributeValue returning a +1 retained CFTypeRef on success.
    let err = unsafe { AXUIElementCopyAttributeValue(element, attr.as_ptr(), &raw mut out) };
    if err != AX_ERROR_SUCCESS {
        return None;
    }
    CfOwned::new(out)
}

fn copy_ax_string(element: AXUIElementRef, attr_name: &str) -> Option<String> {
    let val = copy_ax_attribute(element, attr_name)?;
    cf_string_to_rust(val.as_ptr())
}

fn copy_ax_string_array(element: AXUIElementRef, attr_name: &str) -> Vec<String> {
    let Some(val) = copy_ax_attribute(element, attr_name) else {
        return Vec::new();
    };
    // SAFETY: Validates CFArray type ID before iterating elements.
    unsafe {
        if CFGetTypeID(val.as_ptr()) != CFArrayGetTypeID() {
            return Vec::new();
        }
        let count = CFArrayGetCount(val.as_ptr());
        let mut items = Vec::with_capacity(usize::try_from(count).unwrap_or(0));
        for idx in 0..count {
            let item = CFArrayGetValueAtIndex(val.as_ptr(), idx);
            if let Some(s) = cf_string_to_rust(item) {
                items.push(s);
            }
        }
        items
    }
}

fn copy_ax_elements_from_array(array_ref: CFArrayRef) -> Vec<CfOwned> {
    // SAFETY: Validates CFArray and AXUIElement type IDs and retains each element for ownership.
    unsafe {
        if array_ref.is_null() || CFGetTypeID(array_ref) != CFArrayGetTypeID() {
            return Vec::new();
        }
        let ax_tid = AXUIElementGetTypeID();
        let count = CFArrayGetCount(array_ref);
        let mut items = Vec::with_capacity(usize::try_from(count).unwrap_or(0));
        for idx in 0..count {
            let item = CFArrayGetValueAtIndex(array_ref, idx);
            if !item.is_null()
                && CFGetTypeID(item) == ax_tid
                && let Some(owned) = CfOwned::retained(item)
            {
                items.push(owned);
            }
        }
        items
    }
}

fn copy_ax_windows(app_element: AXUIElementRef) -> Vec<CfOwned> {
    if let Some(windows_val) = copy_ax_attribute(app_element, "AXWindows") {
        let windows = copy_ax_elements_from_array(windows_val.as_ptr());
        if !windows.is_empty() {
            return windows;
        }
    }
    let mut fallback = Vec::new();
    for attr in ["AXFocusedWindow", "AXMainWindow"] {
        if let Some(win) = copy_ax_attribute(app_element, attr) {
            fallback.push(win);
            break;
        }
    }
    fallback
}

fn copy_ax_children(element: AXUIElementRef) -> Vec<CfOwned> {
    let Some(children_val) = copy_ax_attribute(element, "AXChildren") else {
        return Vec::new();
    };
    copy_ax_elements_from_array(children_val.as_ptr())
}

fn read_ax_rect(element: AXUIElementRef) -> Option<ScreenRect> {
    let pos_val = copy_ax_attribute(element, "AXPosition")?;
    let size_val = copy_ax_attribute(element, "AXSize")?;
    let mut pt = CGPoint::default();
    let mut sz = CGSize::default();
    // SAFETY: Verifies AXValue type ID before unpacking CGPoint / CGSize.
    unsafe {
        let ax_val_tid = AXValueGetTypeID();
        if CFGetTypeID(pos_val.as_ptr()) != ax_val_tid
            || CFGetTypeID(size_val.as_ptr()) != ax_val_tid
        {
            return None;
        }
        if !AXValueGetValue(
            pos_val.as_ptr(),
            AX_VALUE_TYPE_CGPOINT,
            (&raw mut pt).cast::<c_void>(),
        ) {
            return None;
        }
        if !AXValueGetValue(
            size_val.as_ptr(),
            AX_VALUE_TYPE_CGSIZE,
            (&raw mut sz).cast::<c_void>(),
        ) {
            return None;
        }
    }
    Some(cg_rect_to_screen_rect(pt.x, pt.y, sz.width, sz.height))
}

struct AxAncestorSummary {
    rects: Vec<ScreenRect>,
    is_draft_hero: bool,
}

fn inspect_ax_ancestors(element: AXUIElementRef, max_levels: usize) -> AxAncestorSummary {
    let mut rects = Vec::with_capacity(3);
    let mut is_draft_hero = false;
    let mut current: Option<CfOwned> = copy_ax_attribute(element, "AXParent");
    for _ in 0..max_levels {
        let Some(parent) = current else {
            break;
        };
        if copy_ax_string(parent.as_ptr(), "AXRole")
            .as_deref()
            .is_some_and(is_ax_ancestor_stop_role)
        {
            break;
        }
        if rects.len() < 3
            && let Some(rect) = read_ax_rect(parent.as_ptr())
        {
            rects.push(rect);
        }
        let classes = copy_ax_string_array(parent.as_ptr(), "AXDOMClassList");
        if is_macos_draft_hero_ancestor(&classes) {
            is_draft_hero = true;
            break;
        }
        current = copy_ax_attribute(parent.as_ptr(), "AXParent");
    }
    AxAncestorSummary {
        rects,
        is_draft_hero,
    }
}

fn find_matching_ax_window(
    app_element: AXUIElementRef,
    target_rect: ScreenRect,
    target_title: &str,
) -> Option<(CfOwned, String)> {
    let windows = copy_ax_windows(app_element);
    let mut best: Option<(i64, CfOwned, String)> = None;
    let mut fallback: Option<(CfOwned, String)> = None;

    for win in windows {
        let title = copy_ax_string(win.as_ptr(), "AXTitle").unwrap_or_default();
        if let Some(ax_rect) = read_ax_rect(win.as_ptr())
            && let Some(dist) = ax_window_match_distance(ax_rect, target_rect, &title, target_title)
        {
            if best
                .as_ref()
                .is_none_or(|(best_dist, _, _)| dist < *best_dist)
            {
                best = Some((dist, win, title));
            }
            continue;
        }
        if fallback.is_none() {
            fallback = Some((win, title));
        }
    }

    best.map(|(_, win, title)| (win, title)).or(fallback)
}

fn read_ax_window_title(pid: u32, target_rect: ScreenRect) -> Option<String> {
    let app = create_ax_application(pid)?;
    let (_, title) = find_matching_ax_window(app.as_ptr(), target_rect, "")?;
    (!title.is_empty()).then_some(title)
}

fn cf_string_from_str(s: &str) -> Option<CfOwned> {
    let len = CFIndex::try_from(s.len()).ok()?;
    // SAFETY: Creates an immutable CFString copying UTF-8 bytes from `s`.
    let raw = unsafe {
        CFStringCreateWithBytes(ptr::null(), s.as_ptr(), len, CF_STRING_ENCODING_UTF8, 0)
    };
    CfOwned::new(raw)
}

fn cf_string_to_rust(cf_str: CFTypeRef) -> Option<String> {
    if cf_str.is_null() {
        return None;
    }
    // SAFETY: Verifies CFString type ID and copies UTF-8 bytes into a properly sized buffer.
    unsafe {
        if CFGetTypeID(cf_str) != CFStringGetTypeID() {
            return None;
        }
        let len = CFStringGetLength(cf_str);
        if len <= 0 {
            return Some(String::new());
        }
        let max_size = CFStringGetMaximumSizeForEncoding(len, CF_STRING_ENCODING_UTF8) + 1;
        let buf_len = usize::try_from(max_size).ok()?;
        let mut buf = vec![0u8; buf_len];
        if CFStringGetCString(
            cf_str,
            buf.as_mut_ptr().cast::<c_char>(),
            max_size,
            CF_STRING_ENCODING_UTF8,
        ) == 0
        {
            return None;
        }
        let cstr = CStr::from_ptr(buf.as_ptr().cast::<c_char>());
        Some(cstr.to_string_lossy().into_owned())
    }
}

fn cf_dict_string(dict: CFDictionaryRef, key: CFStringRef) -> Option<String> {
    // SAFETY: Caller passes a valid CFDictionaryRef and CFStringRef key.
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    cf_string_to_rust(val)
}

fn cf_dict_i32(dict: CFDictionaryRef, key: CFStringRef) -> Option<i32> {
    // SAFETY: Verifies CFNumber type ID before extracting an i32 value.
    unsafe {
        let val = CFDictionaryGetValue(dict, key);
        if val.is_null() || CFGetTypeID(val) != CFNumberGetTypeID() {
            return None;
        }
        let mut out = 0i32;
        if CFNumberGetValue(val, CF_NUMBER_SINT32_TYPE, (&raw mut out).cast::<c_void>()) != 0 {
            Some(out)
        } else {
            None
        }
    }
}

fn cf_dict_f64(dict: CFDictionaryRef, key: CFStringRef) -> Option<f64> {
    // SAFETY: Verifies CFNumber type ID before extracting an f64 value.
    unsafe {
        let val = CFDictionaryGetValue(dict, key);
        if val.is_null() || CFGetTypeID(val) != CFNumberGetTypeID() {
            return None;
        }
        let mut out = 0.0f64;
        if CFNumberGetValue(val, CF_NUMBER_FLOAT64_TYPE, (&raw mut out).cast::<c_void>()) != 0 {
            Some(out)
        } else {
            None
        }
    }
}

fn cf_dict_bool(dict: CFDictionaryRef, key: CFStringRef) -> Option<bool> {
    // SAFETY: Verifies CFBoolean (or CFNumber fallback) type ID before reading boolean state.
    unsafe {
        let val = CFDictionaryGetValue(dict, key);
        if val.is_null() {
            return None;
        }
        if CFGetTypeID(val) == CFBooleanGetTypeID() {
            return Some(CFBooleanGetValue(val) != 0);
        }
        if CFGetTypeID(val) == CFNumberGetTypeID() {
            let mut out = 0i32;
            if CFNumberGetValue(val, CF_NUMBER_SINT32_TYPE, (&raw mut out).cast::<c_void>()) != 0 {
                return Some(out != 0);
            }
        }
        None
    }
}

fn cf_dict_rect(dict: CFDictionaryRef, key: CFStringRef) -> Option<ScreenRect> {
    // SAFETY: Verifies CFDictionary type ID before converting a CGRect dictionary representation.
    unsafe {
        let val = CFDictionaryGetValue(dict, key);
        if val.is_null() || CFGetTypeID(val) != CFDictionaryGetTypeID() {
            return None;
        }
        let mut rect = CGRect::default();
        if CGRectMakeWithDictionaryRepresentation(val, &raw mut rect) {
            Some(cg_rect_to_screen_rect(
                rect.origin.x,
                rect.origin.y,
                rect.size.width,
                rect.size.height,
            ))
        } else {
            None
        }
    }
}

unsafe fn msg_send_ptr(obj: *mut c_void, sel: *mut c_void) -> *mut c_void {
    // SAFETY: Non-variadic cast of objc_msgSend matching id (*)(id, SEL) on arm64 & x86_64.
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void,
        >(objc_msgSend as *const ());
        f(obj, sel)
    }
}

unsafe fn msg_send_ptr_i32(obj: *mut c_void, sel: *mut c_void, arg: i32) -> *mut c_void {
    // SAFETY: Non-variadic cast of objc_msgSend matching id (*)(id, SEL, int32_t).
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void, i32) -> *mut c_void,
        >(objc_msgSend as *const ());
        f(obj, sel, arg)
    }
}

unsafe fn msg_send_i32(obj: *mut c_void, sel: *mut c_void) -> i32 {
    // SAFETY: Non-variadic cast of objc_msgSend matching int32_t (*)(id, SEL).
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void) -> i32,
        >(objc_msgSend as *const ());
        f(obj, sel)
    }
}

unsafe fn msg_send_isize(obj: *mut c_void, sel: *mut c_void) -> isize {
    // SAFETY: Non-variadic cast of objc_msgSend matching NSInteger (*)(id, SEL).
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void) -> isize,
        >(objc_msgSend as *const ());
        f(obj, sel)
    }
}

unsafe fn msg_send_void_bool(obj: *mut c_void, sel: *mut c_void, flag: i8) {
    // SAFETY: Non-variadic cast of objc_msgSend matching void (*)(id, SEL, BOOL).
    unsafe {
        let f = std::mem::transmute::<*const (), unsafe extern "C" fn(*mut c_void, *mut c_void, i8)>(
            objc_msgSend as *const (),
        );
        f(obj, sel, flag);
    }
}

unsafe fn msg_send_void_ptr(obj: *mut c_void, sel: *mut c_void, arg: *mut c_void) {
    // SAFETY: Non-variadic cast of objc_msgSend matching void (*)(id, SEL, id).
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void),
        >(objc_msgSend as *const ());
        f(obj, sel, arg);
    }
}

unsafe fn msg_send_void_usize(obj: *mut c_void, sel: *mut c_void, arg: usize) {
    // SAFETY: Non-variadic cast of objc_msgSend matching void (*)(id, SEL, NSUInteger).
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void, usize),
        >(objc_msgSend as *const ());
        f(obj, sel, arg);
    }
}

unsafe fn msg_send_void_isize(obj: *mut c_void, sel: *mut c_void, arg: isize) {
    // SAFETY: Non-variadic cast of objc_msgSend matching void (*)(id, SEL, NSInteger).
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void, isize),
        >(objc_msgSend as *const ());
        f(obj, sel, arg);
    }
}

unsafe fn msg_send_void_isize_isize(obj: *mut c_void, sel: *mut c_void, a: isize, b: isize) {
    // SAFETY: Non-variadic cast of objc_msgSend matching void (*)(id, SEL, NSInteger, NSInteger).
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void, isize, isize),
        >(objc_msgSend as *const ());
        f(obj, sel, a, b);
    }
}

unsafe fn msg_send_set_frame(obj: *mut c_void, sel: *mut c_void, frame: CGRect, display: i8) {
    // SAFETY: Non-variadic cast of objc_msgSend matching void (*)(id, SEL, NSRect, BOOL).
    // Returns void, so regular objc_msgSend is used on both aarch64 and x86_64.
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void, CGRect, i8),
        >(objc_msgSend as *const ());
        f(obj, sel, frame, display);
    }
}

unsafe fn msg_send_rect(obj: *mut c_void, sel: *mut c_void) -> CGRect {
    #[cfg(target_arch = "x86_64")]
    let raw = objc_msgSend_stret as *const ();
    #[cfg(not(target_arch = "x86_64"))]
    let raw = objc_msgSend as *const ();
    // SAFETY: Selects objc_msgSend_stret on x86_64 (32-byte CGRect sret) and objc_msgSend on arm64.
    unsafe {
        let f = std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(*mut c_void, *mut c_void) -> CGRect,
        >(raw);
        f(obj, sel)
    }
}
