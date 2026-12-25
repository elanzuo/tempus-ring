// Load only the selected window's layout and runtime.
window.addEventListener('DOMContentLoaded', async () => {
  if (new URLSearchParams(window.location.search).get('window') === 'settings') {
    const { SettingsWindowApp } = await import('./settings-window');
    await new SettingsWindowApp().initialize();
    return;
  }
  const { TempusRingApp } = await import('./main-window');
  await new TempusRingApp().initialize();
});
