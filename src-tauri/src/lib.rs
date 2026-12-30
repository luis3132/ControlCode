//! Control Code — el backend de la app.
//!
//! Cada módulo cubre un dominio; `app` es el que los ensambla y arranca Tauri.

mod accounts;
mod android;
mod agents;
mod app;
mod chat;
mod database;
mod desktop;
mod explorer;
pub mod extensions;
mod forge;
mod graphify;
mod ios;
pub mod ipc;
mod lsp;
mod mac;
mod marketplace;
mod orchestrator;
mod pages;
mod prelaunch;
mod procs;
mod preview;
mod remote;
mod runs;
mod scm;
mod session;
mod skills;
pub mod ssh;
mod sync;
mod terminal;
mod updates;
mod usage;
mod util;
mod window;

pub use app::run;
