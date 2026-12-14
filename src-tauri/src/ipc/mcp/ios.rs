//! Las tools de los dispositivos Apple: las mismas de Android, con lo que iOS tiene distinto
//! (la pantalla se lee por OCR, las coordenadas son puntos y no hay shell).

use serde_json::{json, Value};

/// Igual que una de Android: la operación (de `ios.run`), si solo mira y si se aprueba sola.
pub(super) type IosTool = super::AndroidTool;

const DEVICE: &str = "Name or id of the device (from ios_devices). Only needed when several are ready; by default the \
one you used last, or the one the user is looking at.";

fn props(mut properties: Value) -> Value {
    properties["device"] = json!({ "type": "string", "description": DEVICE });
    properties
}

fn target() -> Value {
    json!({
        "ref": { "type": "string", "description": "A ref from ios_snapshot, e.g. \"i12\"." },
        "text": { "type": "string", "description": "Visible text to find on the current screen (slower than a ref)." },
        "x": { "type": "number", "description": "Horizontal position in iOS points (instead of ref/text)." },
        "y": { "type": "number", "description": "Vertical position in iOS points." },
    })
}

pub(super) const IOS_TOOLS: &[IosTool] = &[
    IosTool {
        name: "ios_devices",
        op: "devices",
        read_only: true,
        auto: true,
        description: "List the iPhones and iPads connected to this Mac and the iOS simulators (id, name, iOS version, \
state), and the simulators that can be booted.",
        properties: || json!({}),
        required: &[],
    },
    IosTool {
        name: "ios_simulator",
        op: "simulator",
        read_only: false,
        auto: false,
        description: "Boot an iOS simulator and wait until it is ready (up to 150 s), or shut it down. It shows up \
inside Control Code: there is no need to open the Simulator app. It turns off when Control Code closes.",
        properties: || json!({
            "device": { "type": "string", "description": "Name or id, as ios_devices lists it." },
            "action": { "type": "string", "enum": ["boot", "shutdown"], "description": "Default: boot." },
            "light": { "type": "boolean", "description": "Boot without iOS background services (Siri, iCloud, Spotlight, Health…): it uses much less CPU and memory, but those do not work." },
        }),
        required: &["device"],
    },
    IosTool {
        name: "ios_snapshot",
        op: "snapshot",
        read_only: true,
        auto: true,
        description: "Read the text on the device screen: one line per text with its center in iOS points and a ref \
(i1, i2…) to act on. It is read by looking at the screen (OCR), so icons, switches and pictures without text are not \
listed: use ios_screenshot for those. Refs are valid until the screen changes: take a new snapshot after acting.",
        properties: || props(json!({})),
        required: &[],
    },
    IosTool {
        name: "ios_screenshot",
        op: "screenshot",
        read_only: true,
        auto: true,
        description: "A picture of the device screen, scaled down. Use it when ios_snapshot is not enough: to check \
how something looks, or to tap something that has no text. The text says how to convert what you measure on it to \
iOS points.",
        properties: || props(json!({ "max": { "type": "number", "description": "Longest side of the image in pixels (320-2000). Default 1280." } })),
        required: &[],
    },
    IosTool {
        name: "ios_tap",
        op: "tap",
        read_only: false,
        auto: true,
        description: "Tap like a finger would: by ref, by visible text, or by coordinates. `hold_ms` makes it a long \
press; `double` a double tap. The user sees the touch drawn in your color.",
        properties: || {
            let mut p = target();
            p["hold_ms"] = json!({ "type": "number", "description": "Long press for this many milliseconds (e.g. 800)." });
            p["double"] = json!({ "type": "boolean", "description": "Double tap." });
            props(p)
        },
        required: &[],
    },
    IosTool {
        name: "ios_swipe",
        op: "swipe",
        read_only: false,
        auto: true,
        description: "Swipe or scroll. With `direction` it scrolls the screen (through the text given by ref/text, if \
any) so that you see what is further in that direction: down shows what is below. With from_x/from_y/to_x/to_y it \
drags exactly between those points: that is also how to go back (from x=1 to the middle), pull to refresh or move a \
slider.",
        properties: || {
            let mut p = target();
            p["direction"] = json!({ "type": "string", "enum": ["up", "down", "left", "right"] });
            p["amount"] = json!({ "type": "number", "description": "How far, as a fraction of the screen (0.1-1). Default 0.7." });
            p["from_x"] = json!({ "type": "number" });
            p["from_y"] = json!({ "type": "number" });
            p["to_x"] = json!({ "type": "number" });
            p["to_y"] = json!({ "type": "number" });
            p["duration_ms"] = json!({ "type": "number", "description": "How long the finger moves (50-5000). Default 300; slower is a drag, faster a fling." });
            props(p)
        },
        required: &[],
    },
    IosTool {
        name: "ios_type",
        op: "type",
        read_only: false,
        auto: true,
        description: "Type text into the focused field, or first tap the field given by `ref` or `target`. Newlines \
press enter. It types on a US hardware keyboard: accents, ñ and emoji are left out and the result says which.",
        properties: || props(json!({
            "text": { "type": "string", "description": "What to type." },
            "ref": { "type": "string", "description": "Field to tap first: a ref from ios_snapshot." },
            "target": { "type": "string", "description": "Field to tap first, by its visible text or placeholder." },
            "clear": { "type": "boolean", "description": "Delete what the field had before typing." },
            "submit": { "type": "boolean", "description": "Press enter at the end." },
        })),
        required: &["text"],
    },
    IosTool {
        name: "ios_key",
        op: "key",
        read_only: false,
        auto: true,
        description: "Press a keyboard key: enter, delete, escape, tab, space, up, down, left or right. Several, \
comma-separated, are pressed in order. For the buttons of the device use ios_button.",
        properties: || props(json!({ "key": { "type": "string", "description": "e.g. \"enter\" or \"tab, tab, enter\"." } })),
        required: &["key"],
    },
    IosTool {
        name: "ios_button",
        op: "button",
        read_only: false,
        auto: true,
        description: "Press a button of the device: home, lock or siri. Simulators can also be turned with rotate_left \
and rotate_right. Real devices also have volume_up, volume_down, mute, control_center, notification_center, spotlight \
and app_switcher.",
        properties: || props(json!({ "button": { "type": "string", "description": "e.g. \"home\"." } })),
        required: &["button"],
    },
    IosTool {
        name: "ios_app",
        op: "app",
        read_only: false,
        auto: true,
        description: "Apps on the device: launch or stop one by bundle id, open a URL or deep link, list the installed \
ones, or say which one is running (simulators only).",
        properties: || props(json!({
            "action": { "type": "string", "enum": ["launch", "stop", "open_url", "list", "current"], "description": "Default: current." },
            "bundle": { "type": "string", "description": "e.g. com.example.app (launch, stop)." },
            "url": { "type": "string", "description": "For open_url: https://… or myapp://screen." },
            "filter": { "type": "string", "description": "For list: only apps containing this." },
            "all": { "type": "boolean", "description": "For list: include system apps." },
        })),
        required: &[],
    },
    IosTool {
        name: "ios_install",
        op: "install",
        read_only: false,
        auto: false,
        description: "Install an app (path relative to the project) or uninstall one. A simulator takes the .app that \
Xcode builds for it; a real device takes a .app or .ipa signed for that device.",
        properties: || props(json!({
            "action": { "type": "string", "enum": ["install", "uninstall"], "description": "Default: install." },
            "path": { "type": "string", "description": "The .app or .ipa, e.g. build/Build/Products/Debug-iphonesimulator/App.app." },
            "bundle": { "type": "string", "description": "For uninstall." },
        })),
        required: &[],
    },
    IosTool {
        name: "ios_wait",
        op: "wait",
        read_only: true,
        auto: true,
        description: "Wait until a text appears on screen (or disappears, with `gone`), or, without `text`, until the \
screen stops changing (after a navigation or an animation).",
        properties: || props(json!({
            "text": { "type": "string", "description": "Visible text to wait for." },
            "gone": { "type": "boolean", "description": "Wait for it to disappear instead." },
            "timeout_s": { "type": "number", "description": "1-60. Default 10." },
        })),
        required: &[],
    },
    IosTool {
        name: "ios_log",
        op: "log",
        read_only: true,
        auto: true,
        description: "Read the log of a simulator: the last seconds, only one app's (by bundle id), only errors, or \
the lines matching a pattern. Real devices do not expose theirs.",
        properties: || props(json!({
            "seconds": { "type": "number", "description": "How far back (1-3600). Default 60." },
            "lines": { "type": "number", "description": "At most this many of the last lines (1-2000). Default 200." },
            "bundle": { "type": "string", "description": "Only this app." },
            "errors": { "type": "boolean", "description": "Only errors and faults." },
            "debug": { "type": "boolean", "description": "Also info and debug messages." },
            "grep": { "type": "string", "description": "Only lines matching this regex (case-insensitive)." },
        })),
        required: &[],
    },
];

/// Lo que se le explica al modelo sobre iOS, solo donde se puede usar.
pub(super) const INSTRUCTIONS: &str = "\niOS: the simulators of Xcode and the iPhone or iPad plugged into this Mac, shown \
live in Control Code. Use it like a person: ios_simulator boots one, ios_snapshot reads the text on screen and gives \
refs, ios_tap/ios_swipe/ios_type/ios_key/ios_button act, ios_wait after something that loads, ios_screenshot to see \
icons or how it looks, ios_log for crashes. ios_app launches apps and opens deep links. Prefer it over simctl, idb or \
opening the Simulator app.";
