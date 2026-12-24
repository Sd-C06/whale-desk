import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type WindowsNotify = (item: { event_id: string; version: number; title: string; body: string }) => Promise<void>;

// Text enters the XML document through text nodes. The PowerShell program is constant.
const showToast = `
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime]
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$nodes = $xml.GetElementsByTagName('text')
[void]$nodes.Item(0).AppendChild($xml.CreateTextNode($env:DAFEIYU_TOAST_TITLE))
[void]$nodes.Item(1).AppendChild($xml.CreateTextNode($env:DAFEIYU_TOAST_BODY))
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Microsoft.Windows.PowerShell').Show($toast)
`;
export const notifyWindows: WindowsNotify = async ({ title, body }) => {
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(showToast, "utf16le").toString("base64")], { windowsHide: true, timeout: 5000,
    env: { ...process.env, DAFEIYU_TOAST_TITLE: title, DAFEIYU_TOAST_BODY: body } });
};
