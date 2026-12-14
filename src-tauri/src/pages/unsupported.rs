//! Donde todavía no hay páginas nativas: la interfaz pregunta antes (`pages_supported`) y usa
//! el proxy, así que nada de esto debería llegar a llamarse.

use std::path::Path;
use std::rc::Rc;

use serde_json::Value;
use tauri::{Runtime, WebviewWindow};

use super::model::{Cookie, Event, Place};

pub const SUPPORTED: bool = false;
pub const CLICK_THROUGH: bool = false;
pub type Sink = Rc<dyn Fn(&str, Event)>;

const NO: &str = "Este sistema todavía no tiene páginas nativas.";

pub fn set_sink(_: Sink) {}
pub fn open_in<R: Runtime>(_: &WebviewWindow<R>, _: &Path, _: &str, _: &str, _: &str, done: impl FnOnce(Result<(), String>) + 'static) {
    done(Err(NO.into()));
}
pub fn window_moved() {}
pub fn place(_: &str, _: &Place) {}
pub fn navigate(_: &str, _: &str) -> Result<(), String> {
    Err(NO.into())
}
pub fn history(_: &str, _: i32) -> Result<(), String> {
    Err(NO.into())
}
pub fn stop(_: &str) -> Result<(), String> {
    Err(NO.into())
}
pub fn focus(_: &str) -> Result<(), String> {
    Err(NO.into())
}
pub fn release_focus(_: &str) -> Result<(), String> {
    Err(NO.into())
}
pub fn post(_: &str, _: &Value) -> Result<(), String> {
    Err(NO.into())
}
pub fn devtools(_: &str) -> Result<(), String> {
    Err(NO.into())
}
pub fn watch(_: &str, _: bool) -> Result<(), String> {
    Err(NO.into())
}
pub fn find(_: &str, _: &str, _: bool) -> Result<(), String> {
    Err(NO.into())
}
pub fn capture(_: &str, _: crate::preview::snapshot::Done) -> Result<(), String> {
    Err(NO.into())
}
pub fn cookies(_: &str, _: &str, _: impl FnOnce(Vec<Cookie>) + 'static) -> Result<(), String> {
    Err(NO.into())
}
pub fn set_script(_: &str, _: &str, _: impl FnOnce(()) + 'static) -> Result<(), String> {
    Err(NO.into())
}
pub fn delete_cookies(_: &str, _: &str, _: Option<String>, _: impl FnOnce(()) + 'static) -> Result<(), String> {
    Err(NO.into())
}
pub fn close(_: &str) {}
