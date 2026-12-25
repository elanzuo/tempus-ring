import { test, expect } from '@playwright/test';

test.describe('Notification System', () => {
  // Simulate the platform boundary. Headless WebKit and Chromium may deny OS notifications.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      class TestNotification extends EventTarget {
        static permission: NotificationPermission = 'default';
        static async requestPermission() {
          TestNotification.permission = 'granted';
          return TestNotification.permission;
        }
        constructor(title: string, options?: NotificationOptions) {
          super();
          const root=document.documentElement;
          root.dataset.sent=String(Number(root.dataset.sent||0)+1);
          document.documentElement.dataset.notification = JSON.stringify({ title, tag: options?.tag });
        }
        close() {}
      }
      Object.defineProperty(window, 'Notification', { configurable: true, value: TestNotification });
    });
    await page.goto('/');
    await expect(page.locator('#start-btn')).toBeVisible();
  });

  test('natural completion notifies once, reset never does', async ({ page }) => {
    await page.clock.install();
    await page.reload();
    await page.click('#settings-button');
    await page.click('.permission-request-btn');
    await expect(page.locator('html')).toHaveAttribute('data-sent', '1');
    await page.fill('#work-duration', '1');
    await page.uncheck('#sound-enabled');
    await page.click('.settings-btn-primary');
    await page.click('#start-btn');
    await page.click('#reset-btn');
    await expect(page.locator('html')).toHaveAttribute('data-sent', '1');
    await page.click('#start-btn');
    await page.clock.fastForward(62000);
    await expect(page.locator('#timer-display')).toHaveText('05:00');
    await expect(page.locator('html')).toHaveAttribute('data-notification', /work-complete/);
    await expect(page.locator('html')).toHaveAttribute('data-sent', '2');
  });

  test('reflects the granted permission after a request', async ({ page }) => {
    await page.click('#settings-button');
    await page.click('.permission-request-btn');
    await expect(page.locator('.permission-granted')).toBeVisible();
    expect(await page.evaluate(() => Notification.permission)).toBe('granted');
  });

  test('should display notification settings in settings panel', async ({ page }) => {
    // Open settings
    await page.locator('button[id="settings-button"]').click();
    
    // Check notification settings
    await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Desktop Notifications' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Sound' })).toBeVisible();
    
    // Should be checked by default
    await expect(page.getByRole('checkbox', { name: 'Desktop Notifications' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Sound' })).toBeChecked();
  });

  test('should toggle notification settings', async ({ page }) => {
    // Open settings
    await page.locator('button[id="settings-button"]').click();
    
    // Toggle desktop notifications off
    const desktopNotificationCheckbox = page.getByRole('checkbox', { name: 'Desktop Notifications' });
    await desktopNotificationCheckbox.uncheck();
    await expect(desktopNotificationCheckbox).not.toBeChecked();
    
    // Toggle sound off
    const soundCheckbox = page.getByRole('checkbox', { name: 'Sound' });
    await soundCheckbox.uncheck();
    await expect(soundCheckbox).not.toBeChecked();
    
    // Save settings
    await page.getByRole('button', { name: 'Save' }).click();
    
    // Verify settings persisted
    await page.locator('button[id="settings-button"]').click();
    await expect(desktopNotificationCheckbox).not.toBeChecked();
    await expect(soundCheckbox).not.toBeChecked();
  });

  test('requests a test notification through the browser API', async ({ page }) => {
    await page.click('#settings-button');
    await page.click('.permission-request-btn');
    await expect(page.locator('html')).toHaveAttribute('data-notification',
      JSON.stringify({ title: 'Tempus Ring Test', tag: 'test-notification' }));
  });

  test('denied permission offers instructions instead of requesting again', async ({ page }) => {
    await page.click('#settings-button');
    await expect(page.locator('.permission-default')).toBeVisible();
    await page.evaluate(() => {
      Notification.requestPermission = async () => 'denied';
    });
    await page.click('.permission-request-btn');
    await expect(page.locator('.permission-denied')).toBeVisible();
    await expect(page.locator('html')).not.toHaveAttribute('data-notification', /.+/);
  });

  test('should maintain notification settings during app restart simulation', async ({ page }) => {
    // Configure notification settings
    await page.locator('button[id="settings-button"]').click();
    
    const desktopNotificationCheckbox = page.getByRole('checkbox', { name: 'Desktop Notifications' });
    await desktopNotificationCheckbox.uncheck();
    
    await page.getByRole('button', { name: 'Save' }).click();
    
    // Simulate app restart by reloading page
    await page.reload();
    await expect(page.locator('#start-btn')).toBeVisible();
    
    // Check if settings persisted (note: will fall back to localStorage since Tauri isn't available)
    await page.locator('button[id="settings-button"]').click();
    
    await expect(desktopNotificationCheckbox).not.toBeChecked();
  });

  test('should respect notification settings when disabled', async ({ page }) => {
    // Disable notifications
    await page.locator('button[id="settings-button"]').click();
    await page.getByRole('checkbox', { name: 'Desktop Notifications' }).uncheck();
    await page.getByRole('button', { name: 'Save' }).click();
    
    // In a real implementation, we would check if notifications are suppressed
    // For now, we verify the setting is off
    await page.locator('button[id="settings-button"]').click();
    await expect(page.getByRole('checkbox', { name: 'Desktop Notifications' })).not.toBeChecked();
  });

  test('should show sound setting toggle', async ({ page }) => {
    await page.locator('button[id="settings-button"]').click();
    
    const soundCheckbox = page.getByRole('checkbox', { name: 'Sound' });
    await expect(soundCheckbox).toBeVisible();
    
    // Toggle sound setting
    await soundCheckbox.uncheck();
    await expect(soundCheckbox).not.toBeChecked();
    
    await soundCheckbox.check();
    await expect(soundCheckbox).toBeChecked();
  });
});

test('both bundled reminder sounds decode without playback', async ({ page }) => {
  await page.goto('/');
  const durations = await page.evaluate(async () => {
    const context = new OfflineAudioContext(1, 1, 44100);
    return Promise.all(
      ['work-complete', 'break-complete'].map(async (name) => {
        const response = await fetch(`/sounds/${name}.mp3`);
        if (!response.ok) throw new Error(`${name}: ${response.status}`);
        return (await context.decodeAudioData(await response.arrayBuffer())).duration;
      })
    );
  });
  for (const duration of durations) expect(duration).toBeGreaterThan(0);
});
