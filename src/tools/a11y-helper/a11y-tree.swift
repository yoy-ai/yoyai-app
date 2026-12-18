#!/usr/bin/env swift
//
//  a11y-tree.swift — YOY Accessibility Tree Helper
//  Extracts structured UI element trees from macOS apps via AXUIElement API.
//  Usage: a11y-tree [command] [options]
//    Commands:
//      snapshot [--app NAME] [--pid PID] [--depth N] [--interactive] [--json]
//      find     [--app NAME] [--role ROLE] [--label LABEL] [--value VALUE] [--json]
//      click    --ref @eN [--app NAME]
//      type     --ref @eN --text "..." [--app NAME]
//      focused  [--json]
//      windows  [--json]
//      version
//
import Cocoa
import ApplicationServices
import Foundation

// ── Element Data ─────────────────────────────────────────────────────────────

struct AXElement: Codable {
    var ref: String          // @e0, @e1, etc.
    var role: String
    var label: String?
    var value: String?
    var description: String?
    var position: [CGFloat]?  // [x, y]
    var size: [CGFloat]?      // [w, h]
    var enabled: Bool?
    var focused: Bool?
    var children: [AXElement]?
    var actions: [String]?
}

// ── Global ref tracking ─────────────────────────────────────────────────────

private var refMap: [String: AXUIElement] = [:]
private var refCounter = 0

func resetRefs() {
    refMap.removeAll()
    refCounter = 0
}

func makeRef(_ element: AXUIElement) -> String {
    let ref = "@e\(refCounter)"
    refMap[ref] = element
    refCounter += 1
    return ref
}

func getRef(_ ref: String) -> AXUIElement? {
    return refMap[ref]
}

// ── AXUIElement helpers ─────────────────────────────────────────────────────

func getString(_ element: AXUIElement, _ attr: String) -> String? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    guard err == .success else { return nil }
    return value as? String
}

func getBool(_ element: AXUIElement, _ attr: String) -> Bool? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    guard err == .success else { return nil }
    return value as? Bool
}

func getPoint(_ element: AXUIElement, _ attr: String) -> [CGFloat]? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    guard err == .success, let val = value else { return nil }
    // AXValueRef containing CGPoint
    if CFGetTypeID(val) == AXValueGetTypeID() { let axValue = val as! AXValue;
        var point = CGPoint.zero
        if AXValueGetValue(axValue, .cgPoint, &point) {
            return [point.x, point.y]
        }
    }
    return nil
}

func getSize(_ element: AXUIElement, _ attr: String) -> [CGFloat]? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    guard err == .success, let val = value else { return nil }
    if CFGetTypeID(val) == AXValueGetTypeID() { let axValue = val as! AXValue;
        var size = CGSize.zero
        if AXValueGetValue(axValue, .cgSize, &size) {
            return [size.width, size.height]
        }
    }
    return nil
}

func getChildren(_ element: AXUIElement) -> [AXUIElement]? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value)
    guard err == .success else { return nil }
    return value as? [AXUIElement]
}

func getActions(_ element: AXUIElement) -> [String]? {
    var actions: CFArray?
    let err = AXUIElementCopyActionNames(element, &actions)
    guard err == .success else { return nil }
    return actions as? [String]
}

// ── Tree building ───────────────────────────────────────────────────────────

let interactiveRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton",
    "AXComboBox", "AXTextField", "AXTextArea", "AXSecureTextField",
    "AXSearchField", "AXSlider", "AXLink", "AXMenuItem",
    "AXMenuBarItem", "AXTabGroup", "AXDisclosureTriangle",
    "AXStaticText", "AXRow", "AXOutlineRow", "AXCell"
]

func buildElement(_ element: AXUIElement, depth: Int, maxDepth: Int, interactiveOnly: Bool) -> AXElement? {
    let role = getString(element, kAXRoleAttribute as String) ?? "Unknown"
    
    // Filter non-interactive if requested
    if interactiveOnly && !interactiveRoles.contains(role) {
        // Still check children — a non-interactive container may have interactive children
        if let children = getChildren(element) {
            let interactiveChildren = children.compactMap { buildElement($0, depth: depth + 1, maxDepth: maxDepth, interactiveOnly: interactiveOnly) }
            if interactiveChildren.isEmpty { return nil }
            let ref = makeRef(element)
            return AXElement(
                ref: ref, role: role, label: nil, value: nil,
                description: nil, position: nil, size: nil,
                enabled: nil, focused: nil,
                children: interactiveChildren, actions: nil
            )
        }
        return nil
    }
    
    let ref = makeRef(element)
    let position = getPoint(element, kAXPositionAttribute as String)
    let size = getSize(element, kAXSizeAttribute as String)
    
    var children: [AXElement]? = nil
    if depth < maxDepth {
        if let childList = getChildren(element) {
            children = childList.compactMap { buildElement($0, depth: depth + 1, maxDepth: maxDepth, interactiveOnly: interactiveOnly) }
        }
    }
    
    return AXElement(
        ref: ref,
        role: role,
        label: getString(element, kAXTitleAttribute as String) ?? getString(element, kAXDescriptionAttribute as String),
        value: getString(element, kAXValueAttribute as String),
        description: getString(element, kAXDescriptionAttribute as String),
        position: position,
        size: size,
        enabled: getBool(element, kAXEnabledAttribute as String),
        focused: getBool(element, kAXFocusedAttribute as String),
        children: children,
        actions: getActions(element)
    )
}

// ── Find target app ─────────────────────────────────────────────────────────

func findApp(name: String?) -> AXUIElement? {
    let workspace = NSWorkspace.shared
    let apps = workspace.runningApplications
    
    if let name = name {
        let needle = name.lowercased()
        // Preference 1: regular GUI apps (activationPolicy == .regular) — exact name OR bundle match
        let regularApps = apps.filter { $0.activationPolicy == .regular }
        if let app = regularApps.first(where: { ($0.localizedName ?? "").lowercased() == needle }) {
            return AXUIElementCreateApplication(app.processIdentifier)
        }
        if let app = regularApps.first(where: { ($0.bundleIdentifier ?? "").lowercased() == needle }) {
            return AXUIElementCreateApplication(app.processIdentifier)
        }
        // Preference 2: regular GUI apps — substring name match
        if let app = regularApps.first(where: { ($0.localizedName ?? "").lowercased().contains(needle) }) {
            return AXUIElementCreateApplication(app.processIdentifier)
        }
        // Preference 3: any process — exact bundle match (e.g. com.apple.Safari)
        if let app = apps.first(where: { ($0.bundleIdentifier ?? "").lowercased() == needle }) {
            return AXUIElementCreateApplication(app.processIdentifier)
        }
        // Preference 4: any process — substring name match (last resort)
        if let app = apps.first(where: { ($0.localizedName ?? "").lowercased().contains(needle) }) {
            return AXUIElementCreateApplication(app.processIdentifier)
        }
        print("{\"error\": \"App not found: \(name)\"}")
        return nil
    }
    
    // Default: frontmost app
    if let frontApp = workspace.frontmostApplication {
        return AXUIElementCreateApplication(frontApp.processIdentifier)
    }
    
    print("{\"error\": \"No application found\"}")
    return nil
}

func findApp(pid: pid_t) -> AXUIElement {
    return AXUIElementCreateApplication(pid)
}

// ── Commands ────────────────────────────────────────────────────────────────

func cmdSnapshot(appName: String?, pidNum: pid_t?, maxDepth: Int, interactiveOnly: Bool, asJson: Bool) {
    resetRefs()
    
    let axApp: AXUIElement
    if let pid = pidNum {
        axApp = findApp(pid: pid)
    } else if let app = findApp(name: appName) {
        axApp = app
    } else {
        return
    }
    
    let tree = buildElement(axApp, depth: 0, maxDepth: maxDepth, interactiveOnly: interactiveOnly)
    
    if asJson {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .prettyPrinted]
        if let data = try? encoder.encode(tree) {
            print(String(data: data, encoding: .utf8) ?? "{}")
        }
    } else {
        printTree(tree, indent: 0)
    }
}

func printTree(_ element: AXElement?, indent: Int) {
    guard let element = element else { return }
    let prefix = String(repeating: "  ", count: indent)
    var line = "\(prefix)\(element.ref) \(element.role)"
    if let label = element.label, !label.isEmpty { line += " label=\"\(label)\"" }
    if let value = element.value, !value.isEmpty { line += " value=\"\(value.prefix(50))\"" }
    if let pos = element.position, let sz = element.size {
        line += " pos=(\(Int(pos[0])),\(Int(pos[1]))) size=\(Int(sz[0]))x\(Int(sz[1]))"
    }
    if let enabled = element.enabled, !enabled { line += " [disabled]" }
    if let focused = element.focused, focused { line += " [focused]" }
    print(line)
    if let children = element.children {
        for child in children {
            printTree(child, indent: indent + 1)
        }
    }
}

func cmdFind(appName: String?, role: String?, label: String?, value: String?, asJson: Bool) {
    resetRefs()
    
    guard let app = findApp(name: appName) else { return }
    let tree = buildElement(app, depth: 0, maxDepth: 8, interactiveOnly: false)
    
    var results: [AXElement] = []
    findInTree(tree, role: role, label: label, value: value, results: &results)
    
    if results.isEmpty {
        print(asJson ? "{\"found\": 0, \"elements\": []}" : "No matching elements found.")
        return
    }
    
    if asJson {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .prettyPrinted]
        // Strip children for compact results
        var compact = results.map { el -> AXElement in
            var e = el
            e.children = nil
            return e
        }
        if let data = try? encoder.encode(compact) {
            print(String(data: data, encoding: .utf8) ?? "[]")
        }
    } else {
        for r in results {
            printTree(r, indent: 0)
        }
    }
}

func findInTree(_ element: AXElement?, role: String?, label: String?, value: String?, results: inout [AXElement]) {
    guard let element = element else { return }
    
    var match = true
    if let role = role, element.role.lowercased() != role.lowercased() {
        // Also match partial — "button" matches "AXButton"
        if !element.role.lowercased().contains(role.lowercased()) {
            match = false
        }
    }
    if let label = label {
        if let el = element.label {
            if !el.lowercased().contains(label.lowercased()) { match = false }
        } else {
            match = false
        }
    }
    if let value = value {
        if let ev = element.value {
            if !ev.lowercased().contains(value.lowercased()) { match = false }
        } else {
            match = false
        }
    }
    
    if match { results.append(element) }
    
    if let children = element.children {
        for child in children {
            findInTree(child, role: role, label: label, value: value, results: &results)
        }
    }
}

func cmdClick(ref: String, appName: String?) {
    guard let element = getRef(ref) else {
        print("{\"error\": \"Invalid ref: \(ref). Run snapshot first to get refs.\"}")
        return
    }
    
    // Try AXPress first (native click)
    let pressErr = AXUIElementPerformAction(element, kAXPressAction as CFString)
    if pressErr == .success {
        print("{\"success\": true, \"action\": \"AXPress\", \"ref\": \"\(ref)\"}")
        return
    }
    
    // Fallback: get position and use CGEvent click
    if let pos = getPoint(element, kAXPositionAttribute as String),
       let size = getSize(element, kAXSizeAttribute as String) {
        let centerX = pos[0] + size[0] / 2
        let centerY = pos[1] + size[1] / 2
        
        // Move and click via CGEvent
        let moveEvent = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
                                mouseCursorPosition: CGPoint(x: centerX, y: centerY), mouseButton: .left)
        moveEvent?.post(tap: .cghidEventTap)
        
        usleep(50000) // 50ms pause
        
        let downEvent = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown,
                                mouseCursorPosition: CGPoint(x: centerX, y: centerY), mouseButton: .left)
        downEvent?.post(tap: .cghidEventTap)
        
        usleep(50000)
        
        let upEvent = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp,
                              mouseCursorPosition: CGPoint(x: centerX, y: centerY), mouseButton: .left)
        upEvent?.post(tap: .cghidEventTap)
        
        print("{\"success\": true, \"action\": \"CGEvent click\", \"ref\": \"\(ref)\", \"position\": [\(centerX), \(centerY)]}")
    } else {
        print("{\"error\": \"Cannot determine element position for ref: \(ref)\"}")
    }
}

func cmdType(ref: String, text: String, appName: String?) {
    guard let element = getRef(ref) else {
        print("{\"error\": \"Invalid ref: \(ref). Run snapshot first to get refs.\"}")
        return
    }
    
    // Try AXSetValue first (native set)
    let setErr = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFTypeRef)
    if setErr == .success {
        print("{\"success\": true, \"action\": \"AXSetValue\", \"ref\": \"\(ref)\"}")
        return
    }
    
    // Fallback: focus the element, then type via CGEvent
    let focusErr = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, true as CFTypeRef)
    if focusErr == .success {
        usleep(100000) // 100ms for focus to take effect
        
        for char in text {
            let keyCode = charToKeyCode(char)
            let source = CGEventSource(stateID: .hidSystemState)
            
            let downEvent = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true)
            downEvent?.post(tap: .cghidEventTap)
            
            let upEvent = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false)
            upEvent?.post(tap: .cghidEventTap)
            
            usleep(30000) // 30ms between keystrokes
        }
        print("{\"success\": true, \"action\": \"CGEvent type\", \"ref\": \"\(ref)\", \"length\": \(text.count)}")
    } else {
        print("{\"error\": \"Cannot focus element for ref: \(ref)\"}")
    }
}

func charToKeyCode(_ char: Character) -> CGKeyCode {
    // Simplified — maps common ASCII to macOS virtual key codes
    let scalars = String(char).unicodeScalars
    let scalar = scalars[scalars.startIndex].value
    
    switch scalar {
    case 0x20: return 49   // space
    case 0x0D: return 36   // return
    case 0x09: return 48   // tab
    case 0x08: return 51   // delete
    case 0x1B: return 53   // escape
    case 0x2E: return 47   // .
    case 0x2C: return 43   // ,
    case 0x2F: return 44   // /
    case 0x3B: return 41   // ;
    case 0x27: return 39   // '
    case 0x5B: return 33   // [
    case 0x5D: return 30   // ]
    case 0x5C: return 42   // \
    case 0x2D: return 27   // -
    case 0x3D: return 24   // =
    case 0x60: return 50   // `
    default:
        if scalar >= 0x41 && scalar <= 0x5A { // A-Z
            return CGKeyCode(scalar - 0x41 + 0x00)
        }
        if scalar >= 0x61 && scalar <= 0x7A { // a-z
            return CGKeyCode(scalar - 0x61 + 0x00)
        }
        if scalar >= 0x30 && scalar <= 0x39 { // 0-9
            return CGKeyCode(scalar - 0x30 + 0x12)
        }
        return 0 // fallback
    }
}

func cmdFocused(asJson: Bool) {
    let gSystemWide = AXUIElementCreateSystemWide()
    var focused: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(gSystemWide, kAXFocusedUIElementAttribute as CFString, &focused)
    
    guard err == .success, let element = focused else {
        print(asJson ? "{\"error\": \"No focused element\"}" : "No focused element")
        return
    }
    
    resetRefs()
    let ref = makeRef(element as! AXUIElement)
    let role = getString(element as! AXUIElement, kAXRoleAttribute as String) ?? "Unknown"
    let label = getString(element as! AXUIElement, kAXTitleAttribute as String)
    let value = getString(element as! AXUIElement, kAXValueAttribute as String)
    let position = getPoint(element as! AXUIElement, kAXPositionAttribute as String)
    let size = getSize(element as! AXUIElement, kAXSizeAttribute as String)
    
    if asJson {
        let obj: [String: Any?] = [
            "ref": ref,
            "role": role,
            "label": label,
            "value": value,
            "position": position,
            "size": size
        ]
        if let data = try? JSONSerialization.data(withJSONObject: obj.compactMapValues { $0 }, options: [.prettyPrinted, .sortedKeys]) {
            print(String(data: data, encoding: .utf8) ?? "{}")
        }
    } else {
        var line = "\(ref) \(role)"
        if let label = label { line += " label=\"\(label)\"" }
        if let value = value { line += " value=\"\(value)\"" }
        if let pos = position { line += " pos=(\(Int(pos[0])),\(Int(pos[1])))" }
        print(line)
    }
}

func cmdWindows(asJson: Bool) {
    let workspace = NSWorkspace.shared
    let apps = workspace.runningApplications.filter { $0.activationPolicy == .regular }
    
    if asJson {
        let windows = apps.compactMap { app -> [String: Any]? in
            guard let name = app.localizedName else { return nil }
            return [
                "name": name,
                "pid": app.processIdentifier,
                "bundleId": app.bundleIdentifier ?? "",
                "active": app.isActive
            ]
        }
        if let data = try? JSONSerialization.data(withJSONObject: windows, options: [.prettyPrinted, .sortedKeys]) {
            print(String(data: data, encoding: .utf8) ?? "[]")
        }
    } else {
        for app in apps {
            guard let name = app.localizedName else { continue }
            print("\(app.isActive ? "→ " : "  ")\(name) (pid=\(app.processIdentifier))")
        }
    }
}

// ── Main ────────────────────────────────────────────────────────────────────

func printUsage() {
    print("""
    YOY Accessibility Tree Helper v1.0.0
    
    Usage: a11y-tree <command> [options]
    
    Commands:
      snapshot   Get UI element tree of an application
      find       Search for elements by role/label/value
      click      Click an element by ref
      type       Type text into an element by ref
      focused    Get the currently focused element
      windows    List running application windows
      version    Print version
    
    Options:
      --app NAME       Target application name (default: frontmost)
      --pid PID        Target application by process ID
      --depth N        Max tree depth (default: 5)
      --interactive    Only show interactive elements
      --role ROLE      Filter by role (for find)
      --label LABEL    Filter by label (for find)
      --value VALUE    Filter by value (for find)
      --ref @eN        Element reference (for click/type)
      --text TEXT      Text to type (for type)
      --json           Output as JSON
    """)
}


// ── W37: action recording (focus-change + value-diff proxy) ───────────────
final class RecCtx {
    var events: [[String: Any]] = []
    var lastFocusedSig = ""
    var lastValue = ""
    var started = Date()
    let isoFmt = ISO8601DateFormatter()
    func emit(_ type: String, _ fields: [String: Any]) {
        var evt: [String: Any] = ["type": type, "ts": isoFmt.string(from: Date())]
        for (k, v) in fields { evt[k] = v }
        events.append(evt)
        if let data = try? JSONSerialization.data(withJSONObject: evt, options: [.sortedKeys]),
           let line = String(data: data, encoding: .utf8) {
            print(line)
            FileHandle.standardError.write(Data("[REC \(type)]\n".utf8))
        }
    }
}

func describeElement(_ el: AXUIElement) -> [String: Any] {
    var out: [String: Any] = [:]
    for (attr, key) in [(kAXRoleAttribute as CFString, "role"), (kAXTitleAttribute as CFString, "title"),
                        (kAXValueAttribute as CFString, "value"), (kAXDescriptionAttribute as CFString, "desc"),
                        (kAXIdentifierAttribute as CFString, "axid")] {
        var v: CFTypeRef?
        if AXUIElementCopyAttributeValue(el, attr, &v) == .success, let val = v {
            let s = "\(val)"
            if s.count > 120 { out[key] = String(s.prefix(120)) } else { out[key] = s }
        }
    }
    return out
}

var gSystemWide = AXUIElementCreateSystemWide()

func cmdRecord(seconds: Double) {
    let ctx = RecCtx()
    var observer: AXObserver?
    guard AXObserverCreate(getpid(), { (_, _, notification, refcon) in
        guard let refcon = refcon else { return }
        let rec = Unmanaged<RecCtx>.fromOpaque(refcon).takeUnretainedValue()
        let note = notification as String
        if note == kAXFocusedUIElementChangedNotification as String {
            var focused: CFTypeRef?
            if AXUIElementCopyAttributeValue(gSystemWide, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
               let el = focused {
                let desc = describeElement(el as! AXUIElement)
                let sig = "\(desc["role"] ?? "")|\(desc["title"] ?? "")|\(desc["desc"] ?? "")"
                if sig != rec.lastFocusedSig, !(desc["role"] as? String ?? "").isEmpty {
                    rec.lastFocusedSig = sig
                    rec.lastValue = desc["value"] as? String ?? ""
                    rec.emit("focus_element", desc)
                }
            }
        }
    }, &observer) == .success, let obs = observer else {
        print("{\"error\": \"AXObserverCreate failed — check Accessibility permission\"}")
        exit(1)
    }
    let refcon = Unmanaged.passUnretained(ctx).toOpaque()
    AXObserverAddNotification(obs, gSystemWide, kAXFocusedUIElementChangedNotification as CFString, refcon)
    CFRunLoopAddSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(obs), .defaultMode)

    // value-diff poller for focused element (typing proxy)
    let poller = Timer(timeInterval: 0.3, repeats: true) { _ in
        var focused: CFTypeRef?
        if AXUIElementCopyAttributeValue(gSystemWide, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
           let el = focused {
            let desc = describeElement(el as! AXUIElement)
            if let v = desc["value"] as? String, v != ctx.lastValue, !v.isEmpty {
                ctx.lastValue = v
                ctx.emit("value_changed", ["role": desc["role"] ?? "", "title": desc["title"] ?? "", "value": String(v.suffix(80))])
            }
        }
    }
    RunLoop.current.add(poller, forMode: .common)
    ctx.emit("rec_start", ["seconds": seconds])
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    ctx.emit("rec_end", ["events": ctx.events.count])
}

// Parse arguments
let args = CommandLine.arguments.dropFirst()
if args.isEmpty { printUsage(); exit(0) }

let command = args.first!
var rest = Array(args.dropFirst())

// Parse flags
func flag(_ name: String) -> String? {
    guard let idx = rest.firstIndex(of: "--\(name)") else { return nil }
    guard idx + 1 < rest.count else { return "" }
    let val = rest[idx + 1]
    if val.hasPrefix("--") { return "" }
    return val
}

func boolFlag(_ name: String) -> Bool {
    return rest.contains("--\(name)")
}

switch command {
case "snapshot":
    let depth = Int(flag("depth") ?? "5") ?? 5
    cmdSnapshot(
        appName: flag("app"),
        pidNum: flag("pid").flatMap { Int32($0) },
        maxDepth: depth,
        interactiveOnly: boolFlag("interactive"),
        asJson: boolFlag("json")
    )
case "find":
    cmdFind(
        appName: flag("app"),
        role: flag("role"),
        label: flag("label"),
        value: flag("value"),
        asJson: boolFlag("json")
    )
case "click":
    guard let ref = flag("ref") else {
        print("{\"error\": \"--ref required for click\"}")
        exit(1)
    }
    cmdClick(ref: ref, appName: flag("app"))
case "type":
    guard let ref = flag("ref"), let text = flag("text") else {
        print("{\"error\": \"--ref and --text required for type\"}")
        exit(1)
    }
    cmdType(ref: ref, text: text, appName: flag("app"))
case "focused":
    cmdFocused(asJson: boolFlag("json"))
case "windows":
    cmdWindows(asJson: boolFlag("json"))
case "record":
    let secs = Double(flag("seconds") ?? "10") ?? 10
    cmdRecord(seconds: secs)
case "version":
    print("a11y-tree v1.0.0")
default:
    print("Unknown command: \(command)")
    printUsage()
}
