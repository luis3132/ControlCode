//! Escribe y devuelve el `disabled.plist` del simulador (ver `simulator::slim`). Solo con el simulador
//! apagado: el `launchd_sim` lee el archivo cuando sube.

use std::fs;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::sel;

use super::objc::{call, class, ns_string};
use crate::ios::simulator::slim;

/// Pone los servicios del modo liviano como apagados, guardando antes el original. Devuelve cuántas
/// etiquetas tiene el archivo ahora.
pub fn apply(udid: &str) -> Result<usize, String> {
    let (file, original) = slim::paths(udid).ok_or("UDID inválido.")?;
    // Quedó una copia de una vez que no terminó (la app se cayó en medio del arranque): esa es el original
    // de verdad.
    restore(udid);
    fs::create_dir_all(file.parent().ok_or("ruta sin carpeta")?).map_err(|e| e.to_string())?;
    if file.exists() {
        fs::copy(&file, &original).map_err(|e| format!("No se guardó el original del modo liviano: {e}"))?;
    } else {
        fs::write(&original, b"").map_err(|e| e.to_string())?;
    }
    let path = ns_string(&file.to_string_lossy());
    let path_ptr = Retained::as_ptr(&path) as *mut AnyObject;
    // SAFETY: NSMutableDictionary y NSNumber, públicos; `dictionaryWithContentsOfFile:` devuelve +0 o nil.
    let written = unsafe {
        let dict_class = class(c"NSMutableDictionary").expect("Foundation");
        let mut dict = call!(dict_class, sel!(dictionaryWithContentsOfFile:), path_ptr => *mut AnyObject; -> *mut AnyObject);
        if dict.is_null() {
            dict = call!(dict_class, sel!(dictionary); -> *mut AnyObject);
        }
        let yes = call!(class(c"NSNumber").expect("Foundation"), sel!(numberWithBool:), true => bool; -> *mut AnyObject);
        for label in slim::LABELS {
            let key = ns_string(label);
            call!(dict, sel!(setObject:forKey:), yes => *mut AnyObject, Retained::as_ptr(&key) as *mut AnyObject => *mut AnyObject; -> ());
        }
        let ok = call!(dict, sel!(writeToFile:atomically:), path_ptr => *mut AnyObject, true => bool; -> bool);
        ok.then(|| call!(dict, sel!(count); -> usize))
    };
    match written {
        Some(count) => Ok(count),
        None => {
            restore(udid);
            Err("No se pudo escribir la lista de servicios del modo liviano.".into())
        }
    }
}

/// Devuelve el archivo original, si Control Code lo cambió. Sin copia guardada no hace nada.
pub fn restore(udid: &str) {
    let Some((file, original)) = slim::paths(udid) else { return };
    let Ok(meta) = fs::metadata(&original) else { return };
    let result = if meta.len() == 0 {
        fs::remove_file(&original).and_then(|_| match fs::remove_file(&file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        })
    } else {
        fs::rename(&original, &file)
    };
    if let Err(e) = result {
        eprintln!("[ios] no se devolvió el disabled.plist original de {udid}: {e}");
    }
}

/// Devuelve el original de todo simulador que quedó con el archivo cambiado (la app se cayó en medio de un
/// arranque).
pub fn restore_leftovers() {
    let Ok(entries) = fs::read_dir("/private/var/tmp") else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(udid) = name.to_str().and_then(|n| n.strip_prefix("com.apple.CoreSimulator.SimDevice.")) else { continue };
        if entry.path().join("disabled.cc-original.plist").exists() {
            restore(udid);
        }
    }
}
