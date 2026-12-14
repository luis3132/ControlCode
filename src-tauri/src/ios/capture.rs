//! La foto de la pantalla de un dispositivo Apple, en memoria: pasarla a un formato que un
//! modelo pueda ver y saber si la pantalla sigue cambiando. Sacarla es cosa de `ops`.

use image::RgbImage;

/// Los píxeles BGRA de una `IOSurface` (filas de `width * 4` bytes) como imagen.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn from_bgra(data: &[u8], width: usize, height: usize) -> Option<RgbImage> {
    let rgb = data.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]).collect();
    RgbImage::from_raw(width as u32, height as u32, rgb)
}

/// La imagen en JPEG con el lado más largo de hasta `max` píxeles, y su tamaño.
pub fn jpeg(image: &RgbImage, max: u32) -> Result<(Vec<u8>, u32, u32), String> {
    let longest = image.width().max(image.height()).max(1);
    let scale = (f64::from(max) / f64::from(longest)).min(1.0);
    let size = |side: u32| ((f64::from(side) * scale).round() as u32).max(1);
    let small = image::imageops::thumbnail(image, size(image.width()), size(image.height()));
    let mut out = Vec::new();
    small
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Jpeg)
        .map_err(|e| format!("Could not encode the screenshot: {e}"))?;
    Ok((out, small.width(), small.height()))
}

/// Una miniatura en grises, para comparar dos momentos de la pantalla.
pub fn digest(image: &RgbImage) -> Vec<u8> {
    let (w, h) = (48, (48 * image.height() / image.width().max(1)).max(1));
    image::imageops::thumbnail(image, w, h).pixels().map(|p| ((u32::from(p[0]) + u32::from(p[1]) * 2 + u32::from(p[2])) / 4) as u8).collect()
}

/// Si entre dos miniaturas cambió la pantalla. El cursor que titila en un campo o el reloj de
/// la barra de estado no cuentan: son un par de puntos, no una pantalla nueva.
pub fn changed(before: &[u8], after: &[u8]) -> bool {
    if before.len() != after.len() {
        return true;
    }
    let moved = before.iter().zip(after).filter(|(a, b)| a.abs_diff(**b) > 12).count();
    moved * 500 > before.len()
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn los_pixeles_bgra_pasan_a_rgb() {
        let image = from_bgra(&[1, 2, 3, 255, 4, 5, 6, 255], 2, 1).unwrap();
        assert_eq!(image.get_pixel(0, 0).0, [3, 2, 1]);
        assert_eq!(image.get_pixel(1, 0).0, [6, 5, 4]);
        assert!(from_bgra(&[1, 2, 3, 255], 2, 1).is_none());
    }

    #[test]
    fn la_foto_se_achica_al_lado_mas_largo_y_nunca_se_agranda() {
        let image = RgbImage::new(1170, 2532);
        let (bytes, w, h) = jpeg(&image, 1280).unwrap();
        assert_eq!((w, h), (591, 1280));
        assert_eq!(&bytes[..2], &[0xFF, 0xD8]);
        assert_eq!(jpeg(&RgbImage::new(100, 200), 1280).unwrap().1, 100);
    }

    #[test]
    fn un_cursor_que_titila_no_es_un_cambio_y_una_pantalla_nueva_si() {
        let blank = RgbImage::new(390, 844);
        let mut cursor = blank.clone();
        for y in 400..420 {
            cursor.put_pixel(50, y, image::Rgb([255, 255, 255]));
        }
        let mut other = blank.clone();
        for (_, y, p) in other.enumerate_pixels_mut() {
            if y > 600 {
                *p = image::Rgb([255, 255, 255]);
            }
        }
        assert!(!changed(&digest(&blank), &digest(&cursor)));
        assert!(changed(&digest(&blank), &digest(&other)));
        assert!(changed(&digest(&blank), &digest(&RgbImage::new(844, 390))));
    }
}
