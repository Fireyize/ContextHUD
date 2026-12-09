// Prevent Windows from opening a blank console window in both debug and release builds.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

fn main() {
    contexthud_desktop_lib::run();
}
