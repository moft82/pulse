import * as vscode from "vscode";
import { PulseController } from "./vscode/controller";
import { PulseDashboardViewProvider } from "./vscode/webview";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const controller = new PulseController(context);
  const dashboardProvider = new PulseDashboardViewProvider(controller);

  context.subscriptions.push(
    controller,
    vscode.window.registerWebviewViewProvider(PulseDashboardViewProvider.viewId, dashboardProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("pulse.openDashboard", () => {
      void vscode.commands.executeCommand("workbench.view.extension.pulse-ai");
    }),
    vscode.commands.registerCommand("pulse.switchAccount", () => controller.showSwitchAccountPicker()),
    vscode.commands.registerCommand("pulse.copyDailyDigest", () => controller.copyDigest("today")),
    vscode.commands.registerCommand("pulse.copyWeeklyDigest", () => controller.copyDigest("7d")),
    vscode.commands.registerCommand("pulse.refreshQuotas", async () => {
      const count = await controller.refreshQuotas({ manual: false });
      void vscode.window.showInformationMessage(`Pulse AI: Refreshed ${count} provider quota(s).`);
    }),
    vscode.commands.registerCommand("pulse.exportReport", () => controller.exportReport()),
    vscode.commands.registerCommand("pulse.openTerminalWithAccount", () => controller.openTerminalWithActiveAccount()),
    vscode.commands.registerCommand("pulse.testOpenCodexGateway", () => controller.testOpenCodexGateway()),
    vscode.commands.registerCommand("pulse.openWebDashboard", () => controller.openWebDashboard()),
  );

  await controller.start();
}

export function deactivate(): void {
  // Handled via context.subscriptions disposal.
}
