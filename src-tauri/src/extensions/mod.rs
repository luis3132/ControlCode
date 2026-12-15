//! Extensiones: lo que otra persona le agrega a la app sin tocar su código.
//!
//! El diseño entero está en `docs/extensiones.md`. Lo que hay hoy es la fase 1: cada
//! extensión es una carpeta con un `extension.json`, aporta su propio servidor MCP y sus
//! comandos, y los atiende un proceso que habla JSON-RPC con la app. Fase 2: sus
//! pantallas, en tabs y barras laterales.
//!
//! - [`manifest`] — el `extension.json` y sus reglas.
//! - [`registry`] — cuáles hay y en qué workspaces están activas.
//! - [`backend`] — el proceso y el protocolo. No conoce a la app.
//! - [`host`] — cuándo se lanza, quién lo comparte, qué pasa si se cae.
//! - [`api`] — la API del host, para el backend y para la interfaz, con sus permisos.
//! - [`storage`] — `host/storage.*`.
//! - [`agents`] — sus servidores en la config de cada agente.
//! - [`commands`] — `ext.*`: la CLI y el puente MCP (`ccode mcp --ext <id>`).
//! - [`market`] — instalar y actualizar desde un repositorio con `registry.json`.
//! - [`protocol`] — `ccext://`, los archivos de la interfaz de cada una.
//! - [`ui`] — lo que pide la interfaz de la app.

pub mod agents;
pub(crate) mod api;
mod backend;
mod commands;
mod host;
pub mod manifest;
pub mod market;
pub mod protocol;
pub(crate) mod registry;
mod storage;
pub mod ui;
#[cfg(test)]
mod test;

pub use commands::run;
pub use host::stop_all;
