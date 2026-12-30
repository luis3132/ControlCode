import { useEffect, useRef } from "react";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Image } from "@tauri-apps/api/image";
import { IconMenuItem, Menu, MenuItem, PredefinedMenuItem } from "@tauri-apps/api/menu";

import type { ContextMenuItem, ContextMenuProps } from "@/shared/ui/ContextMenu";
import { hintAccelerator } from "@/shared/ui/hintAccelerator";

/** Lado del punto de color, en píxeles: el sistema lo achica al alto del renglón. */
const DOT = 36;

function dot(color: string): Promise<Image> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = DOT;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.arc(DOT / 2, DOT / 2, DOT / 3.4, 0, Math.PI * 2);
  ctx.fill();
  return Image.new(new Uint8Array(ctx.getImageData(0, 0, DOT, DOT).data.buffer), DOT, DOT);
}

async function toNative(item: ContextMenuItem) {
  const options = {
    // El ✓ de "este es el elegido" no es una tecla: va adelante, como marca el sistema.
    // Y un `&` suelto se borraría (es la marca de tecla de Windows): va doble.
    text: (item.hint === "✓" ? `✓ ${item.label}` : item.label).replace(/&/g, "&&"),
    enabled: !item.disabled,
    accelerator: hintAccelerator(item.hint),
    action: () => item.onSelect(),
  };
  const entry = item.color
    ? await IconMenuItem.new({ ...options, icon: await dot(item.color) })
    : await MenuItem.new(options);
  return item.separator ? [await PredefinedMenuItem.new({ item: "Separator" }), entry] : [entry];
}

/** El menú de click derecho de macOS. No dibuja nada: lo muestra el sistema. */
export function NativeContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  // Lo que había al abrirlo: un menú abierto no cambia aunque la app se vuelva a pintar.
  const opened = useRef({ items, onClose });
  opened.current.onClose = onClose;

  useEffect(() => {
    let cancelled = false;
    const show = async () => {
      const entries = (await Promise.all(opened.current.items.map(toNative))).flat();
      // Una raya arriba de todo no separa nada.
      if (opened.current.items[0]?.separator) entries.shift();
      if (cancelled || entries.length === 0) return;
      const menu = await Menu.new({ items: entries });
      if (!cancelled) await menu.popup(new LogicalPosition(x, y));
      // Lo elegido avisa por su cuenta, quizá después de que el menú se cierra: soltarlo ya
      // se llevaría ese aviso.
      setTimeout(() => {
        for (const resource of [menu, ...entries]) resource.close().catch(() => {});
      }, 2000);
    };
    show().catch(console.error).finally(() => { if (!cancelled) opened.current.onClose(); });
    return () => { cancelled = true; };
  }, [x, y]);

  return null;
}
