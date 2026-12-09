#![allow(unsafe_code)]
#![allow(clippy::cast_possible_truncation, clippy::cast_possible_wrap)]

use std::ffi::c_void;
use std::mem::size_of;
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};

use windows::Win32::Foundation::{
    CloseHandle, HWND, LPARAM, POINT, RECT, RPC_E_CHANGED_MODE, S_FALSE, S_OK, TRUE, WPARAM,
};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CLOAKED, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DwmGetWindowAttribute,
    DwmSetWindowAttribute,
};
use windows::Win32::Graphics::Gdi::{
    MONITOR_DEFAULTTONEAREST, MonitorFromPoint, MonitorFromWindow,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, HWINEVENTHOOK, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationCondition,
    IUIAutomationTreeWalker, SetWinEventHook, TreeScope_Descendants,
    UIA_BoundingRectanglePropertyId, UIA_ClassNamePropertyId, UIA_ControlTypePropertyId,
    UIA_EditControlTypeId, UIA_NamePropertyId, UnhookWinEvent,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    CHILDID_SELF, DispatchMessageW, EVENT_OBJECT_CREATE, EVENT_OBJECT_DESTROY, EVENT_OBJECT_FOCUS,
    EVENT_OBJECT_HIDE, EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_REORDER,
    EVENT_OBJECT_SHOW, EVENT_OBJECT_VALUECHANGE, EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND,
    EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZESTART,
    EnumChildWindows, EnumWindows, GW_HWNDPREV, GWL_EXSTYLE, GWLP_HWNDPARENT, GetClassNameW,
    GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowTextLengthW,
    GetWindowTextW, GetWindowThreadProcessId, HWND_TOP, IsIconic, IsWindow, IsWindowVisible, MSG,
    MsgWaitForMultipleObjects, OBJID_WINDOW, PM_REMOVE, PeekMessageW, QS_ALLINPUT,
    SMTO_ABORTIFHUNG, SW_HIDE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SendMessageTimeoutW,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, TranslateMessage, WINEVENT_OUTOFCONTEXT,
    WINEVENT_SKIPOWNPROCESS, WM_GETOBJECT, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_EX_TOPMOST, WS_EX_TRANSPARENT,
};
use windows::core::{BOOL, PWSTR};

use crate::model::ScreenRect;
use crate::parse::{is_composer_class, is_t3_process};

const CHROMIUM_WINDOW_CLASS: &str = "Chrome_WidgetWin_1";
const OBJID_CLIENT_LPARAM: isize = -4;
const WAKE_TIMEOUT_MS: u32 = 500;
const BASE_DPI: f64 = 96.0;

pub const EVENT_FLAG_WINDOW_MOVE: u32 = 1 << 0;
pub const EVENT_FLAG_ZORDER: u32 = 1 << 1;
pub const EVENT_FLAG_UIA: u32 = 1 << 2;

static PENDING_EVENTS: AtomicU32 = AtomicU32::new(0);

#[derive(Debug, Clone)]
pub struct RawWindow {
    pub hwnd: u64,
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

fn hwnd_to_u64(hwnd: HWND) -> u64 {
    hwnd.0 as usize as u64
}

fn u64_to_hwnd(id: u64) -> HWND {
    HWND(usize::try_from(id).unwrap_or(0) as *mut c_void)
}

fn rect_from_win32(rect: RECT) -> ScreenRect {
    ScreenRect::from_ltrb(rect.left, rect.top, rect.right, rect.bottom)
}

/// RAII guard for multi-threaded COM initialization on the tracker thread.
pub struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    pub fn init_mta() -> Option<Self> {
        // SAFETY: Initializes COM for the current thread in MTA mode.
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if hr == S_OK || hr == S_FALSE {
            Some(Self {
                should_uninit: true,
            })
        } else if hr == RPC_E_CHANGED_MODE {
            Some(Self {
                should_uninit: false,
            })
        } else {
            None
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            // SAFETY: Matches the successful CoInitializeEx on this thread.
            unsafe { CoUninitialize() };
        }
    }
}

/// Cached COM UI Automation 3 client for querying T3 Code composer elements.
pub struct UiaClient {
    automation: IUIAutomation,
    edit_condition: IUIAutomationCondition,
    cache_request: IUIAutomationCacheRequest,
    control_walker: IUIAutomationTreeWalker,
}

impl UiaClient {
    pub fn new() -> Option<Self> {
        // SAFETY: Caller holds an active COM apartment via ComGuard.
        unsafe {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
            let edit_condition = automation
                .CreatePropertyCondition(
                    UIA_ControlTypePropertyId,
                    &VARIANT::from(UIA_EditControlTypeId.0),
                )
                .ok()?;
            let cache_request = automation.CreateCacheRequest().ok()?;
            cache_request.AddProperty(UIA_NamePropertyId).ok()?;
            cache_request.AddProperty(UIA_ClassNamePropertyId).ok()?;
            cache_request
                .AddProperty(UIA_BoundingRectanglePropertyId)
                .ok()?;
            let control_walker = automation.ControlViewWalker().ok()?;
            Some(Self {
                automation,
                edit_condition,
                cache_request,
                control_walker,
            })
        }
    }

    pub fn query_composers(&self, hwnd_id: u64, window_rect: ScreenRect) -> Vec<RawComposer> {
        let hwnd = u64_to_hwnd(hwnd_id);
        let mut results = Vec::new();
        // SAFETY: Standard UIA3 COM calls against a validated window handle.
        unsafe {
            let Ok(root) = self.automation.ElementFromHandle(hwnd) else {
                return results;
            };
            let Ok(edits) = root.FindAllBuildCache(
                TreeScope_Descendants,
                &self.edit_condition,
                &self.cache_request,
            ) else {
                return results;
            };
            let count = edits.Length().unwrap_or(0);
            for i in 0..count {
                let Ok(element) = edits.GetElement(i) else {
                    continue;
                };
                let Ok(class_name) = element.CachedClassName() else {
                    continue;
                };
                if !is_composer_class(&class_name.to_string()) {
                    continue;
                }
                let Ok(raw_input_rect) = element.CachedBoundingRectangle() else {
                    continue;
                };
                let input_rect = rect_from_win32(raw_input_rect);
                if input_rect.width <= 20
                    || input_rect.height <= 10
                    || !input_rect.intersects(window_rect)
                {
                    continue;
                }

                let raw_name = element.CachedName().map_or_default(|s| s.to_string());

                // P1 is the immediate ControlView parent card container around composer-tiptap.
                let card_rect = self
                    .control_walker
                    .GetParentElement(&element)
                    .ok()
                    .and_then(|parent| parent.CurrentBoundingRectangle().ok())
                    .map(rect_from_win32)
                    .filter(|rect| {
                        rect.width >= 80 && rect.height >= 20 && rect.intersects(window_rect)
                    })
                    .unwrap_or(input_rect);

                let center_x = card_rect.x.saturating_add(card_rect.width / 2);
                let center_y = card_rect.y.saturating_add(card_rect.height / 2);
                let dpi_scale = monitor_dpi_scale_for_point(center_x, center_y, hwnd_id);

                results.push(RawComposer {
                    raw_name,
                    card_rect,
                    input_rect,
                    dpi_scale,
                });
            }
        }
        results
    }
}

/// Manages Win32 out-of-context `WinEvent` hooks for global focus/minimize and T3-specific updates.
pub struct WinEventWatcher {
    global_hook: HWINEVENTHOOK,
    process_hook: HWINEVENTHOOK,
    hooked_pid: Option<u32>,
}

impl WinEventWatcher {
    pub fn new() -> Self {
        // SAFETY: Out-of-context WinEvent hook delivers callbacks on this thread's message queue.
        let global_hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_MINIMIZEEND,
                None,
                Some(win_event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
        };
        Self {
            global_hook,
            process_hook: HWINEVENTHOOK::default(),
            hooked_pid: None,
        }
    }

    pub fn sync_target_pid(&mut self, pid: Option<u32>) {
        if self.hooked_pid == pid {
            return;
        }
        if !self.process_hook.is_invalid() {
            // SAFETY: Unhooks a valid hook created on this thread.
            let _ = unsafe { UnhookWinEvent(self.process_hook) };
            self.process_hook = HWINEVENTHOOK::default();
        }
        self.hooked_pid = pid;
        if let Some(target_pid) = pid {
            // SAFETY: Hooks object-level events exclusively for T3 Code's process.
            self.process_hook = unsafe {
                SetWinEventHook(
                    EVENT_OBJECT_CREATE,
                    EVENT_OBJECT_VALUECHANGE,
                    None,
                    Some(win_event_proc),
                    target_pid,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                )
            };
        }
    }

    pub fn wait_and_drain(&self, timeout_ms: u32) -> u32 {
        let _ = self.global_hook;
        // SAFETY: Sleeps until a queued WinEvent message arrives or timeout_ms elapses,
        // then dispatches all queued messages on this thread.
        unsafe {
            let _ = MsgWaitForMultipleObjects(None, false, timeout_ms, QS_ALLINPUT);
            let mut msg = MSG::default();
            while PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&raw const msg);
                let _ = DispatchMessageW(&raw const msg);
            }
        }
        PENDING_EVENTS.swap(0, Ordering::AcqRel)
    }
}

impl Drop for WinEventWatcher {
    fn drop(&mut self) {
        // SAFETY: Unhooks valid WinEvent hooks created on this thread.
        unsafe {
            if !self.process_hook.is_invalid() {
                let _ = UnhookWinEvent(self.process_hook);
            }
            if !self.global_hook.is_invalid() {
                let _ = UnhookWinEvent(self.global_hook);
            }
        }
    }
}

unsafe extern "system" fn win_event_proc(
    _hook: HWINEVENTHOOK,
    event: u32,
    _hwnd: HWND,
    id_object: i32,
    id_child: i32,
    _id_event_thread: u32,
    _dwms_event_time: u32,
) {
    let flags = match event {
        EVENT_SYSTEM_FOREGROUND | EVENT_SYSTEM_MINIMIZESTART | EVENT_SYSTEM_MINIMIZEEND => {
            EVENT_FLAG_ZORDER | EVENT_FLAG_WINDOW_MOVE | EVENT_FLAG_UIA
        }
        EVENT_SYSTEM_MOVESIZESTART => EVENT_FLAG_WINDOW_MOVE,
        EVENT_SYSTEM_MOVESIZEEND => EVENT_FLAG_WINDOW_MOVE | EVENT_FLAG_UIA,
        EVENT_OBJECT_LOCATIONCHANGE => {
            if id_object == OBJID_WINDOW.0 && id_child == CHILDID_SELF as i32 {
                EVENT_FLAG_WINDOW_MOVE
            } else {
                EVENT_FLAG_UIA
            }
        }
        EVENT_OBJECT_REORDER => EVENT_FLAG_ZORDER | EVENT_FLAG_UIA,
        EVENT_OBJECT_CREATE
        | EVENT_OBJECT_DESTROY
        | EVENT_OBJECT_SHOW
        | EVENT_OBJECT_HIDE
        | EVENT_OBJECT_FOCUS
        | EVENT_OBJECT_NAMECHANGE
        | EVENT_OBJECT_VALUECHANGE => EVENT_FLAG_UIA,
        _ => 0,
    };
    if flags != 0 {
        PENDING_EVENTS.fetch_or(flags, Ordering::Release);
    }
}

/// Finds the best candidate T3 Code main window (preferring foreground, then largest visible,
/// then minimized).
pub fn find_t3_window() -> Option<RawWindow> {
    struct SearchState {
        own_pid: u32,
        foreground: HWND,
        candidates: Vec<RawWindow>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        // SAFETY: lparam points to SearchState on the caller's stack for the duration of EnumWindows.
        let state = unsafe { &mut *(lparam.0 as *mut SearchState) };
        let mut pid = 0u32;
        // SAFETY: Standard Win32 query on an enumerated HWND.
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&raw mut pid));
        }
        if pid == 0 || pid == state.own_pid {
            return TRUE;
        }
        let class_name = read_class_name(hwnd);
        if class_name != CHROMIUM_WINDOW_CLASS {
            return TRUE;
        }
        let title = read_window_title(hwnd);
        let Some(exe_stem) = read_process_stem(pid) else {
            return TRUE;
        };
        if !is_t3_process(&exe_stem, &title) {
            return TRUE;
        }
        let Some(info) = inspect_window(hwnd, pid, title, state.foreground) else {
            return TRUE;
        };
        // Skip tiny Electron helper/devtools windows when not minimized.
        if info.visible && (info.rect.width <= 200 || info.rect.height <= 200) {
            return TRUE;
        }
        state.candidates.push(info);
        TRUE
    }

    // SAFETY: GetCurrentProcessId / GetForegroundWindow / EnumWindows are standard Win32 calls.
    let mut state = unsafe {
        SearchState {
            own_pid: GetCurrentProcessId(),
            foreground: GetForegroundWindow(),
            candidates: Vec::new(),
        }
    };
    // SAFETY: Stack pointer remains valid throughout synchronous EnumWindows.
    let _ = unsafe {
        EnumWindows(
            Some(enum_proc),
            LPARAM((&raw mut state).cast::<c_void>() as isize),
        )
    };

    state.candidates.sort_by(|a, b| {
        b.foreground
            .cmp(&a.foreground)
            .then_with(|| b.visible.cmp(&a.visible))
            .then_with(|| {
                let area_a = i64::from(a.rect.width.max(0)) * i64::from(a.rect.height.max(0));
                let area_b = i64::from(b.rect.width.max(0)) * i64::from(b.rect.height.max(0));
                area_b.cmp(&area_a)
            })
    });
    state.candidates.into_iter().next()
}

/// Fast-path refresh for an already discovered T3 Code HWND.
pub fn read_window_state(hwnd_id: u64) -> Option<RawWindow> {
    let hwnd = u64_to_hwnd(hwnd_id);
    // SAFETY: Validates handle before querying window state.
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&raw mut pid));
        if pid == 0 {
            return None;
        }
        let title = read_window_title(hwnd);
        let foreground = GetForegroundWindow();
        inspect_window(hwnd, pid, title, foreground)
    }
}

/// Wakes Chromium's passive UI Automation tree using `WM_GETOBJECT` (`OBJID_CLIENT = -4`)
/// on the main window and every child HWND (including `Chrome_RenderWidgetHostHWND`).
pub fn wake_chromium_accessibility(hwnd_id: u64) {
    unsafe extern "system" fn wake_child(child: HWND, _lparam: LPARAM) -> BOOL {
        send_wm_getobject(child);
        TRUE
    }

    let hwnd = u64_to_hwnd(hwnd_id);
    send_wm_getobject(hwnd);
    // SAFETY: Enumerates direct/descendant child HWNDs synchronously.
    let _ = unsafe { EnumChildWindows(Some(hwnd), Some(wake_child), LPARAM(0)) };
}

fn send_wm_getobject(hwnd: HWND) {
    let mut result = 0usize;
    // SAFETY: Standard passive accessibility wake ping with abort-if-hung timeout.
    let _ = unsafe {
        SendMessageTimeoutW(
            hwnd,
            WM_GETOBJECT,
            WPARAM(0),
            LPARAM(OBJID_CLIENT_LPARAM),
            SMTO_ABORTIFHUNG,
            WAKE_TIMEOUT_MS,
            Some(&raw mut result),
        )
    };
}

/// Returns the effective DPI scale factor for the monitor containing `(x, y)`.
pub fn monitor_dpi_scale_for_point(x: i32, y: i32, fallback_hwnd_id: u64) -> f64 {
    // SAFETY: Standard HiDPI Win32 queries with safe fallbacks.
    unsafe {
        let monitor = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
        let mut dpi_x = 0u32;
        let mut dpi_y = 0u32;
        if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &raw mut dpi_x, &raw mut dpi_y).is_ok()
            && dpi_x > 0
        {
            return f64::from(dpi_x) / BASE_DPI;
        }
        let hwnd = u64_to_hwnd(fallback_hwnd_id);
        let window_dpi = GetDpiForWindow(hwnd);
        if window_dpi > 0 {
            return f64::from(window_dpi) / BASE_DPI;
        }
        let win_monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if GetDpiForMonitor(
            win_monitor,
            MDT_EFFECTIVE_DPI,
            &raw mut dpi_x,
            &raw mut dpi_y,
        )
        .is_ok()
            && dpi_x > 0
        {
            return f64::from(dpi_x) / BASE_DPI;
        }
    }
    1.0
}

/// Configures a Tauri overlay window as non-activating, skip-taskbar, clickable, and borderless.
///
/// Drops `WS_EX_TRANSPARENT` so clicks reach the HUD bar and popovers while `WS_EX_NOACTIVATE`
/// prevents stealing keyboard focus from T3 Code's composer.
pub fn configure_overlay_window(overlay_hwnd_id: u64) {
    let hwnd = u64_to_hwnd(overlay_hwnd_id);
    // SAFETY: Updates extended styles and DWM corner preference on our own overlay HWND.
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }
        let current = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let add = (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW).0 as isize;
        let remove = (WS_EX_APPWINDOW | WS_EX_TRANSPARENT).0 as isize;
        let next = (current | add) & !remove;
        if next != current {
            let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
        }
        let pref = DWMWCP_DONOTROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&raw const pref).cast(),
            size_of::<u32>() as u32,
        );
    }
}

/// Toggles `WS_EX_NOACTIVATE` so an inline text input (e.g. custom token cap) can receive
/// keyboard input while keeping the overlay non-activating during normal clicks.
pub fn set_overlay_focusable(overlay_hwnd_id: u64, focusable: bool) {
    let hwnd = u64_to_hwnd(overlay_hwnd_id);
    // SAFETY: Updates WS_EX_NOACTIVATE on our own overlay HWND.
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }
        let current = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let flag = WS_EX_NOACTIVATE.0 as isize;
        let next = if focusable {
            current & !flag
        } else {
            current | flag
        };
        if next != current {
            let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
        }
    }
}

/// Positions an overlay window in physical screen coordinates and z-orders it directly above
/// `target_hwnd_id` without activating or floating over unrelated apps.
pub fn sync_overlay_window(
    overlay_hwnd_id: u64,
    target_hwnd_id: u64,
    rect: ScreenRect,
    all_overlay_hwnds: &[u64],
) {
    let overlay = u64_to_hwnd(overlay_hwnd_id);
    let target = u64_to_hwnd(target_hwnd_id);
    // SAFETY: Positions and z-orders our own non-activating overlay relative to target.
    unsafe {
        if !IsWindow(Some(overlay)).as_bool() || !IsWindow(Some(target)).as_bool() {
            return;
        }
        let current_owner = GetWindowLongPtrW(overlay, GWLP_HWNDPARENT);
        let desired_owner = target.0 as isize;
        if current_owner != desired_owner {
            let _ = SetWindowLongPtrW(overlay, GWLP_HWNDPARENT, desired_owner);
        }

        let insert_after = find_insert_after_above(target, all_overlay_hwnds);
        let _ = SetWindowPos(
            overlay,
            Some(insert_after),
            rect.x,
            rect.y,
            rect.width.max(1),
            rect.height.max(1),
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

/// Detaches any cross-process owner and hides the overlay window.
pub fn hide_overlay_window(overlay_hwnd_id: u64) {
    let overlay = u64_to_hwnd(overlay_hwnd_id);
    // SAFETY: Clears owner and hides our own overlay HWND.
    unsafe {
        if !IsWindow(Some(overlay)).as_bool() {
            return;
        }
        if GetWindowLongPtrW(overlay, GWLP_HWNDPARENT) != 0 {
            let _ = SetWindowLongPtrW(overlay, GWLP_HWNDPARENT, 0);
        }
        let _ = ShowWindow(overlay, SW_HIDE);
    }
}

unsafe fn find_insert_after_above(target: HWND, all_overlay_hwnds: &[u64]) -> HWND {
    let mut cursor = target;
    for _ in 0..64 {
        // SAFETY: Caller verified target is a valid window handle.
        let Ok(prev) = (unsafe { GetWindow(cursor, GW_HWNDPREV) }) else {
            return HWND_TOP;
        };
        if prev.0.is_null() {
            return HWND_TOP;
        }
        let prev_id = hwnd_to_u64(prev);
        if all_overlay_hwnds.contains(&prev_id) {
            cursor = prev;
            continue;
        }
        // SAFETY: Reading extended style of an existing top-level HWND.
        let ex_style = unsafe { GetWindowLongPtrW(prev, GWL_EXSTYLE) };
        if (ex_style & (WS_EX_TOPMOST.0 as isize)) != 0 {
            return HWND_TOP;
        }
        return prev;
    }
    HWND_TOP
}

fn inspect_window(hwnd: HWND, pid: u32, title: String, foreground: HWND) -> Option<RawWindow> {
    // SAFETY: Standard Win32 window state queries on a valid HWND.
    unsafe {
        let is_visible = IsWindowVisible(hwnd).as_bool();
        let is_minimized = IsIconic(hwnd).as_bool();
        let is_cloaked = is_window_cloaked(hwnd);
        let mut raw_rect = RECT::default();
        if GetWindowRect(hwnd, &raw mut raw_rect).is_err() {
            return None;
        }
        let rect = rect_from_win32(raw_rect);
        let visible = is_visible && !is_minimized && !is_cloaked && rect.is_valid();
        if !visible && !is_minimized {
            return None;
        }
        Some(RawWindow {
            hwnd: hwnd_to_u64(hwnd),
            pid,
            title,
            rect,
            visible,
            foreground: foreground == hwnd,
        })
    }
}

fn is_window_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    // SAFETY: Reads DWMWA_CLOAKED (non-zero when window is on another virtual desktop).
    let ok = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&raw mut cloaked).cast(),
            size_of::<u32>() as u32,
        )
        .is_ok()
    };
    ok && cloaked != 0
}

fn read_class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    // SAFETY: Buffer length matches slice capacity.
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    let Ok(len) = usize::try_from(len) else {
        return String::new();
    };
    String::from_utf16_lossy(&buf[..len])
}

fn read_window_title(hwnd: HWND) -> String {
    // SAFETY: Allocates buffer matching reported title length plus NUL terminator.
    unsafe {
        let Ok(len) = usize::try_from(GetWindowTextLengthW(hwnd)) else {
            return String::new();
        };
        if len == 0 {
            return String::new();
        }
        let mut buf = vec![0u16; len.saturating_add(1)];
        let Ok(copied) = usize::try_from(GetWindowTextW(hwnd, &mut buf)) else {
            return String::new();
        };
        String::from_utf16_lossy(&buf[..copied])
    }
}

fn read_process_stem(pid: u32) -> Option<String> {
    // SAFETY: Opens process with minimal query-only access and closes handle before returning.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &raw mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if !ok || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        Path::new(&full)
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
    }
}
