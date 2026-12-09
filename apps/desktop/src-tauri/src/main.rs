// Release builds on Windows open no extra console window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    contexthud_desktop_lib::run();
}
