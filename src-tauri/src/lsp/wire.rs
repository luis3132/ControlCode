//! El formato de LSP en el cable: `Content-Length: N\r\n\r\n` y N bytes de JSON.

use std::io::{self, BufRead, Write};

pub fn write_message(out: &mut impl Write, body: &[u8]) -> io::Result<()> {
    write!(out, "Content-Length: {}\r\n\r\n", body.len())?;
    out.write_all(body)?;
    out.flush()
}

/// Un mensaje entero. `None`: se cerró la salida del servidor.
///
/// Un encabezado sin `Content-Length` o roto es un error: no hay forma de saber dónde
/// empieza el próximo mensaje, así que seguir leyendo solo produciría basura.
pub fn read_message(input: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut length = None;
    let mut headers = false;
    let mut line = String::new();
    loop {
        line.clear();
        if input.read_line(&mut line)? == 0 {
            return Ok(None);
        }
        let header = line.trim_end_matches(['\r', '\n']);
        if header.is_empty() {
            // Líneas vacías antes del primer encabezado: algunos servidores las dejan.
            if headers {
                break;
            }
            continue;
        }
        headers = true;
        if let Some((name, value)) = header.split_once(':')
            && name.trim().eq_ignore_ascii_case("content-length")
        {
            let n = value.trim().parse::<usize>().map_err(|_| io::Error::new(io::ErrorKind::InvalidData, format!("Content-Length inválido: {header}")))?;
            length = Some(n);
        }
    }
    let n = length.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "mensaje sin Content-Length"))?;
    let mut body = vec![0; n];
    input.read_exact(&mut body)?;
    Ok(Some(body))
}
