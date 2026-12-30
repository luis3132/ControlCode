//! Los comandos que atiende el servidor IPC, uno por dominio.

mod agents;
mod android;
mod app;
mod ask;
mod browser;
mod canvas;
mod dispatch;
mod ios;
mod shared;
mod runs;
mod skills;
mod tabs;
mod watch;
mod windows;
mod workspaces;

pub use dispatch::dispatch;
pub(crate) use tabs::pty_id_for_tab;

#[cfg(test)]
pub(crate) use agents::{match_account_id, match_preset_id};
#[cfg(test)]
pub(crate) use tabs::{init_prompt, match_skill_ids, skill_names, InstalledSkill};
