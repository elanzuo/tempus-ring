// Run with `swift tests/close-to-tray.swift <test-app-pid>` on macOS with Accessibility access.
// Use a disposable instance with its main window open. A regression exits that instance.
import Cocoa

guard CommandLine.arguments.count == 2, let pid = pid_t(CommandLine.arguments[1]),
      let app = NSRunningApplication(processIdentifier: pid) else {
    print("Expected the PID of a running Tempus Ring test instance")
    exit(1)
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else {
        return nil
    }
    return value
}

func mainWindowIsVisible() -> Bool {
    let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]]
    return windows?.contains {
        $0[kCGWindowOwnerPID as String] as? pid_t == pid &&
        $0[kCGWindowLayer as String] as? Int == 0
    } == true
}

let process = AXUIElementCreateApplication(pid)
func hasTrayIcon() -> Bool {
    guard let menu = attribute(process, kAXExtrasMenuBarAttribute) else { return false }
    let items = attribute(menu as! AXUIElement, kAXChildrenAttribute) as? [AXUIElement]
    return items?.isEmpty == false
}

guard let windows = attribute(process, kAXWindowsAttribute) as? [AXUIElement],
      windows.count == 1, let main = windows.first,
      attribute(main, kAXTitleAttribute) as? String == "Tempus Ring",
      let close = attribute(main, kAXCloseButtonAttribute),
      mainWindowIsVisible(), hasTrayIcon() else {
    print("Expected only the visible Tempus Ring main window and its tray icon")
    exit(1)
}

guard AXUIElementPerformAction(close as! AXUIElement, kAXPressAction as CFString) == .success else {
    print("Could not press the native close button")
    exit(1)
}
Thread.sleep(forTimeInterval: 1)
guard !app.isTerminated, hasTrayIcon(), !mainWindowIsVisible() else {
    print("FAIL: closing the main window must hide it and keep the tray alive")
    exit(1)
}
print("PASS: main window hidden, process and tray alive")
