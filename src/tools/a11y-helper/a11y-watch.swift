#!/usr/bin/env swift
//
//  a11y-watch.swift — YOY Desktop Sense Daemon (W29)
//  Long-running desktop perception: emits JSONL events to stdout.
//  No screenshots — pure event-driven AX + workspace notifications.
//
//  Event types:
//    app_launched / app_terminated / app_activated / app_deactivated
//    window_title  (focused window title changed)
//    window_count  (window list size changed for an app)
//    sense_hello   (startup banner with baseline state)
//    sense_heartbeat (periodic liveness, default 30s)
//
//  Usage: a11y-watch [--heartbeat SECONDS]
//
import Cocoa
import ApplicationServices
import Foundation

let args = CommandLine.arguments.dropFirst()
var heartbeatSec: Double = 30
if let idx = args.firstIndex(of: "--heartbeat"), idx + 1 < args.count, let v = Double(args[idx + 1]) {
    heartbeatSec = max(5, v)
}

let queue = OperationQueue.main
let isoFormatter = ISO8601DateFormatter()

func emit(_ type: String, _ fields: [String: Any] = [:]) {
    var evt: [String: Any] = ["type": type, "ts": isoFormatter.string(from: Date())]
    for (k, v) in fields { evt[k] = v }
    if let data = try? JSONSerialization.data(withJSONObject: evt, options: [.sortedKeys]) {
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data("\n".utf8))
    }
}

func axTitle(_ pid: pid_t) -> String? {
    let app = AXUIElementCreateApplication(pid)
    var focused: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &focused) == .success,
          let window = focused else { return nil }
    var title: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window as! AXUIElement, kAXTitleAttribute as CFString, &title) == .success,
          let t = title as? String else { return nil }
    return t
}

func windowCount(_ pid: pid_t) -> Int {
    let app = AXUIElementCreateApplication(pid)
    var windows: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows) == .success,
          let arr = windows as? [AXUIElement] else { return -1 }
    return arr.count
}

// ── W36: multi-display sensing ─────────────────────────────────────────────
func displaysSnapshot() -> [[String: Any]] {
    return NSScreen.screens.enumerated().map { (i, s) in
        let f = s.frame
        return ["index": i, "x": Int(f.origin.x), "y": Int(f.origin.y),
                "w": Int(f.size.width), "h": Int(f.size.height),
                "main": s == NSScreen.main]
    }
}
func displayIndex(forFrame f: CGRect) -> Int {
    let mid = CGPoint(x: f.midX, y: f.midY)
    if let i = NSScreen.screens.firstIndex(where: { NSPointInRect(mid, $0.frame) }) { return i }
    return -1
}
func axFrame(_ pid: pid_t) -> CGRect? {
    let app = AXUIElementCreateApplication(pid)
    var focused: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &focused) == .success,
          let window = focused else { return nil }
    var pos: CFTypeRef?; var size: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window as! AXUIElement, kAXPositionAttribute as CFString, &pos) == .success,
          AXUIElementCopyAttributeValue(window as! AXUIElement, kAXSizeAttribute as CFString, &size) == .success else { return nil }
    let p = unsafeBitCast(pos, to: AXValue.self)
    let s = unsafeBitCast(size, to: AXValue.self)
    var pt = CGPoint.zero; var sz = CGSize.zero
    AXValueGetValue(p, AXValueType.cgPoint, &pt); AXValueGetValue(s, AXValueType.cgSize, &sz)
    return CGRect(origin: pt, size: sz)
}

// ── Baseline ────────────────────────────────────────────────────────────────
let workspace = NSWorkspace.shared
let runningApps = workspace.runningApplications.filter { $0.activationPolicy == .regular }
var baseline: [[String: Any]] = runningApps.compactMap { app in
    guard let name = app.localizedName else { return nil }
    return ["name": name, "pid": Int(app.processIdentifier), "active": app.isActive]
}
emit("sense_hello", ["apps": baseline, "count": baseline.count, "displays": displaysSnapshot()])

// ── Workspace notifications ─────────────────────────────────────────────────
let wsCenter = workspace.notificationCenter
let notiMap: [(Notification.Name, String)] = [
    (NSWorkspace.didLaunchApplicationNotification, "app_launched"),
    (NSWorkspace.didTerminateApplicationNotification, "app_terminated"),
    (NSWorkspace.didActivateApplicationNotification, "app_activated"),
    (NSWorkspace.didDeactivateApplicationNotification, "app_deactivated")
]
for (name, evtType) in notiMap {
    wsCenter.addObserver(forName: name, object: nil, queue: queue) { note in
        guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
              app.activationPolicy == .regular, let nm = app.localizedName else { return }
        emit(evtType, ["name": nm, "pid": Int(app.processIdentifier)])
    }
}

// ── Focused window title + window-count watch (cheap AX polls) ─────────────
var lastTitle: String = ""
var lastActivePid: pid_t = 0
var windowCounts: [pid_t: Int] = [:]
var lastDisplayIdx: Int = -2
let watchTimer = Timer(timeInterval: 1.0, repeats: true) { _ in
    queue.addOperation {
        // focused app -> title
        if let front = NSWorkspace.shared.frontmostApplication, let nm = front.localizedName {
            let pid = front.processIdentifier
            let title = axTitle(pid) ?? ""
            if pid != lastActivePid {
                lastActivePid = pid
                lastTitle = title
                windowCounts.removeAll()
                emit("app_focus", ["name": nm, "pid": Int(pid), "title": title])
            } else if title != lastTitle {
                lastTitle = title
                emit("window_title", ["name": nm, "pid": Int(pid), "title": title])
            }
            // window count for the active app only (cheap)
            let wc = windowCount(pid)
            if wc >= 0 {
                if let prev = windowCounts[pid], prev != wc {
                    emit("window_count", ["name": nm, "pid": Int(pid), "count": wc, "prev": prev])
                }
                windowCounts[pid] = wc
            }
            // W36: detect focused window crossing displays
            if let fr = axFrame(pid) {
                let di = displayIndex(forFrame: fr)
                if di != lastDisplayIdx {
                    if lastDisplayIdx >= 0 && di >= 0 {
                        emit("window_display", ["name": nm, "pid": Int(pid), "display": di])
                    }
                    lastDisplayIdx = di
                }
            }
        }
    }
}
RunLoop.current.add(watchTimer, forMode: .common)

// ── Heartbeat ───────────────────────────────────────────────────────────────
let hbTimer = Timer(timeInterval: heartbeatSec, repeats: true) { _ in
    let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    emit("sense_heartbeat", ["apps": apps.count])
}
RunLoop.current.add(hbTimer, forMode: .common)

// ── W36: display connect/disconnect/reconfigure events ─────────────────────
DistributedNotificationCenter.default().addObserver(
    forName: NSNotification.Name("NSApplicationDidChangeScreenParametersNotification"),
    object: nil, queue: queue) { _ in
    emit("display_change", ["displays": displaysSnapshot(), "count": NSScreen.screens.count])
}

// ── Exit on stdin close (parent died) — opt-in via --stdin-watch ───────────
if args.contains("--stdin-watch") {
    queue.addOperation {
        _ = FileHandle.standardInput.readDataToEndOfFile()
        exit(0)  // stdin closed -> parent gone -> clean exit
    }
}
RunLoop.current.run()
