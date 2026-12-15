/**
 * Los iconos que la librería no trae.
 *
 * Todos son de trazo sobre una grilla de 24, `currentColor` y `strokeWidth` parejo, para
 * que convivan con los de `neogestify-ui-components` sin que se note el corte. El tamaño
 * lo pone quien los usa, vía `className`.
 */
type IconProps = { className?: string };

const BASE = {
  viewBox: "0 0 24 24",
  fill: "none" as const,
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** Panel lateral: el rectángulo con una columna marcada. Es el toggle de plegado. */
export function PanelIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </svg>
  );
}

/** Rama de git: el nodo que se separa y vuelve. */
export function BranchIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className} strokeWidth={1.9}>
      <circle cx="6" cy="6" r="2.6" />
      <circle cx="6" cy="18" r="2.6" />
      <circle cx="18" cy="9" r="2.6" />
      <path d="M6 8.6v6.8M18 11.6c0 3.4-4 3-8 3.6" />
    </svg>
  );
}

export function RefreshIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className} strokeWidth={1.8}>
      <path d="M20 11a8 8 0 10-1.6 5.6" />
      <path d="M20 5v6h-6" />
    </svg>
  );
}

/** Los tres puntos del menú contextual del panel. */
export function DotsIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      <circle cx="5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="19" cy="12" r="1.7" />
    </svg>
  );
}

/**
 * Carpeta abierta: la que está desplegada en el explorador.
 *
 * Va acá porque la librería solo trae la cerrada. Y a diferencia del resto de este
 * archivo NO usa `BASE`: esta convive en la misma lista con `FolderIcon` y `DocumentIcon`
 * de la librería, que son de trazo 2 sobre la misma grilla. Parecerse a sus vecinas
 * importa más que parecerse a sus hermanas de archivo — con 1.7 se veía más fina justo al
 * lado de la cerrada, y el cambio de peso se leía como un cambio de estado que no existe.
 */
export function FolderOpenIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {/* El fondo de la carpeta, con su pestaña. */}
      <path d="M4 19V6a2 2 0 012-2h3.6a2 2 0 011.6.8l1.3 1.7H17a2 2 0 012 2v1" />
      {/* La bandeja del frente, inclinada: es lo que la hace leer como abierta. */}
      <path d="M4 19l2.5-8A2 2 0 018.4 9.5H21l-2.5 8a2 2 0 01-1.9 1.5H4z" />
    </svg>
  );
}

/** Globo: una tab de navegador. */
export function GlobeIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" />
    </svg>
  );
}

/** Teléfono: un dispositivo Android. */
export function PhoneIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
      <path d="M10.5 18.5h3" />
    </svg>
  );
}

/** Un iPhone: el mismo teléfono, con la isla arriba. */
export function IphoneIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="6.5" y="2.5" width="11" height="19" rx="3" />
      <path d="M10.75 5.5h2.5" />
    </svg>
  );
}

/** Cámara: sacar una captura. */
export function CameraIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M4 8.5h3.5L9 6h6l1.5 2.5H20a1 1 0 011 1V18a1 1 0 01-1 1H4a1 1 0 01-1-1V9.5a1 1 0 011-1z" />
      <circle cx="12" cy="13.5" r="3.2" />
    </svg>
  );
}

/** Candado: bloquear el teléfono. */
export function LockIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5" />
    </svg>
  );
}

/** Los tres botones de navegación de Android: atrás (triángulo), inicio (círculo) y
 *  recientes (cuadrado), como se dibujan en el teléfono. */
export function NavBackIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M16 5.5v13L6 12z" />
    </svg>
  );
}

export function NavHomeIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <circle cx="12" cy="12" r="6.5" />
    </svg>
  );
}

export function NavRecentsIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

/** Parlante: el volumen del dispositivo. `up` suma las ondas. */
export function VolumeIcon({ className, up }: IconProps & { up?: boolean }) {
  return (
    <svg {...BASE} className={className}>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      <path d="M15.5 9.5a3.5 3.5 0 010 5" />
      {up && <path d="M18 7a7 7 0 010 10" />}
    </svg>
  );
}

/** Encendido: el botón de bloqueo del teléfono. */
export function PowerIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M12 3.5v8" />
      <path d="M7 6.5a7 7 0 1010 0" />
    </svg>
  );
}

/** Cursor sobre un recuadro punteado: marcar un elemento de la página. */
export function PickIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M9 3H5a2 2 0 00-2 2v4M21 9V5a2 2 0 00-2-2h-4M3 15v4a2 2 0 002 2h4" strokeDasharray="0" />
      <path d="M12 12l8.5 3.2-3.6 1.6-1.6 3.6L12 12z" />
    </svg>
  );
}

/** Flecha saliendo de una caja: abrir afuera de la app. */
export function ExternalIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />
    </svg>
  );
}

/** Avión de papel: mandar algo a un agente. */
export function SendIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M21 3L10 14M21 3l-7 18-4-7-7-4 18-7z" />
    </svg>
  );
}

/** Flecha hacia arriba sobre una línea: subir (push). */
export function PushIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M12 17V5M6 11l6-6 6 6M5 20h14" />
    </svg>
  );
}

/** Flecha hacia abajo sobre una línea: traer (pull). */
export function PullIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M12 4v12M6 10l6 6 6-6M5 20h14" />
    </svg>
  );
}

/** Flecha curva hacia atrás: descartar cambios. */
export function UndoIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 010 11H11" />
    </svg>
  );
}

/** El logo de GitHub, de trazo como el resto. */
export function GithubIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 00-1.3-3.2 4.2 4.2 0 00-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 00-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 00-.1 3.2A4.6 4.6 0 004 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
    </svg>
  );
}

/** El logo de GitLab (el zorro), simplificado a trazo. */
export function GitlabIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M12 21l-9-7 2.5-10 3 7h7l3-7L21 14l-9 7z" />
    </svg>
  );
}

/** Un teléfono delante de un monitor: probar la página en otros tamaños. */
export function DevicesIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M17 17H4.5A1.5 1.5 0 013 15.5v-9A1.5 1.5 0 014.5 5h13A1.5 1.5 0 0119 6.5V9M8 21h7M11 17v4" />
      <rect x="15" y="11" width="6" height="10" rx="1.2" />
    </svg>
  );
}

/** Un bicho: el panel de debug de la página. */
export function BugIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M9 7.5V6a3 3 0 016 0v1.5" />
      <rect x="7" y="7.5" width="10" height="12" rx="5" />
      <path d="M12 11v8.5M3.5 13H7M17 13h3.5M4.5 8.5L7.2 10M19.5 8.5L16.8 10M4.5 18.5l2.8-1.6M19.5 18.5l-2.8-1.6" />
    </svg>
  );
}

/** Un panel partido al medio de arriba a abajo: dividir a la derecha. */
export function SplitRightIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M12 4v16" />
    </svg>
  );
}

/** Un panel partido al medio de lado a lado: dividir abajo. */
export function SplitDownIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 12h18" />
    </svg>
  );
}

/** Un lápiz: anotar encima de la página. */
export function PenIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M16.5 3.5a2.1 2.1 0 013 3L8 18l-4 1 1-4 11.5-11.5z" />
      <path d="M14.5 5.5l3 3" />
    </svg>
  );
}

/** Un resaltador: la punta ancha y la línea que deja. */
export function HighlighterIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M15 4l5 5-8 8H7v-5l8-8z" />
      <path d="M7 17l-3 3M4 21h16" />
    </svg>
  );
}

/** Una flecha en diagonal: señalar algo. */
export function ArrowToolIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M5 19L19 5M10 5h9v9" />
    </svg>
  );
}

/** Un rectángulo: encerrar una zona. */
export function RectToolIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="4" y="6" width="16" height="12" rx="1.5" />
    </svg>
  );
}

/** Una T: escribir. */
export function TextToolIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M5 6V5h14v1M12 5v14M9 19h6" />
    </svg>
  );
}

/** Flecha curva hacia adelante: rehacer. */
export function RedoIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 000 11H13" />
    </svg>
  );
}

/** Flecha que gira sobre un rectángulo: cambiar la orientación. */
export function RotateIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="4" y="9" width="11" height="11" rx="1.5" />
      <path d="M13 3.5a7 7 0 017 7M17.5 8.5l2.5 2 2-2.5" />
    </svg>
  );
}

/** Pull request: una rama que vuelve a la principal, con la flecha del pedido. */
export function PullRequestIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className} strokeWidth={1.9}>
      <circle cx="6" cy="6" r="2.6" />
      <circle cx="6" cy="18" r="2.6" />
      <circle cx="18" cy="18" r="2.6" />
      <path d="M6 8.6v6.8M18 15.4V9a3 3 0 00-3-3h-4M13 3.5L10.5 6 13 8.5" />
    </svg>
  );
}

/** Issue: un círculo con un punto, como en GitHub. */
export function IssueIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className} strokeWidth={1.9}>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" />
    </svg>
  );
}

/** Una etiqueta con su agujero: un tag de git. */
export function TagIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M3 12.2V4.5A1.5 1.5 0 014.5 3h7.7a1.5 1.5 0 011 .44l7.4 7.4a1.5 1.5 0 010 2.12l-7.7 7.7a1.5 1.5 0 01-2.12 0l-7.4-7.4A1.5 1.5 0 013 12.2z" />
      <circle cx="7.8" cy="7.8" r="1.4" />
    </svg>
  );
}

/** Tijera: cortar, en el menú del árbol de archivos. */
export function ScissorsIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <circle cx="6" cy="6" r="2.6" />
      <circle cx="6" cy="18" r="2.6" />
      <path d="M8.1 7.6L20 18M8.1 16.4L20 6" />
    </svg>
  );
}

/** Carpeta con un más: nueva carpeta. */
export function FolderPlusIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
      <path d="M12 10.5v5M9.5 13h5" />
    </svg>
  );
}

/** Hoja con un más: nuevo archivo. */
export function FilePlusIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" />
      <path d="M14 3v5h5M12 11.5v5M9.5 14h5" />
    </svg>
  );
}

/** Subprocesos: una línea de actividad, el pulso de algo que corre. */
export function ProcessIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M3 12h4l2.5-6 5 12 2.5-6h4" />
    </svg>
  );
}

/** Avisos: la campana. */
export function BellIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z" />
      <path d="M10 21h4" />
    </svg>
  );
}

/** Tres tarjetas sueltas sobre un lienzo: el modo canvas. */
export function CanvasIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="3" y="4" width="8" height="7" rx="1.5" />
      <rect x="14" y="7" width="7" height="6" rx="1.5" />
      <rect x="6" y="14" width="9" height="6" rx="1.5" />
    </svg>
  );
}

/** Una nota adhesiva con la esquina doblada. */
export function NoteIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M5 4h14v10l-5 6H5z" />
      <path d="M14 20v-6h5" />
      <path d="M8.5 8.5h7M8.5 11.5h4" />
    </svg>
  );
}

/** Cuatro rectángulos en grilla: ordenar. */
export function ArrangeIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="4" y="4" width="7" height="7" rx="1.2" />
      <rect x="13" y="4" width="7" height="7" rx="1.2" />
      <rect x="4" y="13" width="7" height="7" rx="1.2" />
      <rect x="13" y="13" width="7" height="7" rx="1.2" />
    </svg>
  );
}

/** Las cuatro esquinas de un encuadre: ver todo. */
export function FitIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" />
    </svg>
  );
}

/** Una lupa con un más: ver al 100%. */
export function ZoomInIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.4-4.4M11 8.5v5M8.5 11h5" />
    </svg>
  );
}

/** Dos cajas unidas por una flecha en escalera: un diagrama. */
export function DiagramIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="3" y="4" width="7" height="5" rx="1.2" />
      <rect x="14" y="15" width="7" height="5" rx="1.2" />
      <path d="M6.5 9v4.5h11V15" />
    </svg>
  );
}

/** Una hoja con renglones: un documento. */
export function DocIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 12h6M9 15.5h6M9 9h2" />
    </svg>
  );
}

/** Una pantalla sobre un atril: una presentación. */
export function SlidesIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <rect x="3" y="4" width="18" height="12" rx="1.5" />
      <path d="M12 16v4M8.5 20h7M7 8.5h6M7 11.5h4" />
    </svg>
  );
}

/** Extensión: la pieza de rompecabezas, lo que se le agrega a la app. */
export function PuzzleIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M9 4.5a2 2 0 1 1 4 0V6h3a1 1 0 0 1 1 1v3h1.5a2 2 0 1 1 0 4H17v3a1 1 0 0 1-1 1h-3v-1.5a2 2 0 1 0-4 0V18H6a1 1 0 0 1-1-1v-3h1.5a2 2 0 1 0 0-4H5V7a1 1 0 0 1 1-1h3z" />
    </svg>
  );
}

/** Chinche: fijar algo en una barra. */
export function PinIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M9 4h6l-1 5 3 3v2H7v-2l3-3z" />
      <path d="M12 14v6" />
    </svg>
  );
}

/** Problemas: el triángulo de advertencia, como en la barra de estado de un IDE. */
export function ProblemsIcon({ className }: IconProps) {
  return (
    <svg {...BASE} className={className}>
      <path d="M10.3 4.2 2.7 17.5A2 2 0 0 0 4.4 20.5h15.2a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z" />
      <path d="M12 9.5v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}
