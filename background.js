/**
 * Magic Todo - Thunderbird MV3 Background Event Page
 * Keeps extension icon badge synced, schedules task reminder notifications,
 * and handles JSON backup exports via the downloads API.
 * Developer: Al Shimbil Khan <shimbilmax@gmail.com> | +8801516711976
 */

const ext = globalThis.browser ?? globalThis.chrome;

const ALARM_PREFIX = 'magic_todo_due_';
const REPEAT_PREFIX = 'magic_todo_repeat_';
const NOTIF_PREFIX = 'magic_todo_notif_';

const DEFAULT_SETTINGS = {
  notificationsEnabled: true,
  persistentNotifications: false,
  showBadge: true,
  moveCompletedToBottom: true,
  sortByDueDate: true,
  confirmDelete: true
};

function getTodayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getTaskTriggerTimestamp(task) {
  if (!task || task.completed || !task.dueDate || task.alwaysNotify === false) return null;
  const timePart = task.dueTime && /^\d{2}:\d{2}$/.test(task.dueTime) ? task.dueTime : '09:00';
  const [year, month, day] = task.dueDate.split('-').map(Number);
  const [hour, minute] = timePart.split(':').map(Number);
  if (!year || !month || !day) return null;
  const dt = new Date(year, month - 1, day, hour || 0, minute || 0, 0, 0);
  const ts = dt.getTime();
  return Number.isFinite(ts) ? ts : null;
}

async function syncBadge() {
  const data = await ext.storage.local.get(['tasks', 'settings']);
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };

  if (!settings.showBadge) {
    await ext.action.setBadgeText({ text: '' });
    return;
  }

  const alwaysNotifyPendingCount = tasks.filter(
    (t) => !t.completed && t.alwaysNotify !== false
  ).length;
  await ext.action.setBadgeBackgroundColor({ color: '#dc2626' });
  if (ext.action.setBadgeTextColor) {
    await ext.action.setBadgeTextColor({ color: '#ffffff' });
  }
  await ext.action.setBadgeText({
    text:
      alwaysNotifyPendingCount > 0
        ? alwaysNotifyPendingCount > 99
          ? '99+'
          : String(alwaysNotifyPendingCount)
        : ''
  });
}

async function syncAlarms() {
  const data = await ext.storage.local.get(['tasks', 'settings']);
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };

  const existingAlarms = await ext.alarms.getAll();
  const activeTaskIds = new Set(tasks.filter((t) => !t.completed).map((t) => t.id));

  await Promise.all(
    existingAlarms
      .filter(
        (a) =>
          a.name.startsWith(ALARM_PREFIX) ||
          (a.name.startsWith(REPEAT_PREFIX) &&
            (!settings.notificationsEnabled ||
              !settings.persistentNotifications ||
              !activeTaskIds.has(a.name.slice(REPEAT_PREFIX.length))))
      )
      .map((a) => ext.alarms.clear(a.name))
  );

  if (!settings.notificationsEnabled) return;

  const now = Date.now();
  for (const task of tasks) {
    const triggerAt = getTaskTriggerTimestamp(task);
    if (triggerAt && triggerAt > now) {
      await ext.alarms.create(`${ALARM_PREFIX}${task.id}`, { when: triggerAt });
    }
  }
}

async function syncAll() {
  await Promise.all([syncBadge(), syncAlarms()]);
}

async function showTaskNotification(task) {
  const notifId = `${NOTIF_PREFIX}${task.id}`;
  const message = task.notes
    ? task.notes.slice(0, 140)
    : `Due ${task.dueDate}${task.dueTime ? ` at ${task.dueTime}` : ''}`;

  await ext.notifications.clear(notifId).catch(() => {});
  await ext.notifications.create(notifId, {
    type: 'basic',
    iconUrl: ext.runtime.getURL('icon.png'),
    title: `Magic Todo: ${task.title}`,
    message
  });
}

ext.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm || !alarm.name) return;

  let taskId = null;
  if (alarm.name.startsWith(ALARM_PREFIX)) {
    taskId = alarm.name.slice(ALARM_PREFIX.length);
  } else if (alarm.name.startsWith(REPEAT_PREFIX)) {
    taskId = alarm.name.slice(REPEAT_PREFIX.length);
  } else {
    return;
  }

  const data = await ext.storage.local.get(['tasks', 'settings']);
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  if (!settings.notificationsEnabled) return;

  const task = tasks.find((t) => t.id === taskId);
  if (!task || task.completed) {
    await ext.alarms.clear(`${REPEAT_PREFIX}${taskId}`);
    return;
  }

  const isPersistent = Boolean(settings.persistentNotifications);
  await showTaskNotification(task);

  if (isPersistent && alarm.name.startsWith(ALARM_PREFIX)) {
    await ext.alarms.create(`${REPEAT_PREFIX}${task.id}`, { periodInMinutes: 1 });
  }
});

if (ext.notifications.onButtonClicked) {
  ext.notifications.onButtonClicked.addListener(async (notifId, buttonIndex) => {
    if (!notifId.startsWith(NOTIF_PREFIX)) return;
    const taskId = notifId.slice(NOTIF_PREFIX.length);

    await ext.alarms.clear(`${REPEAT_PREFIX}${taskId}`);

    if (buttonIndex === 0) {
      const data = await ext.storage.local.get(['tasks']);
      const tasks = Array.isArray(data.tasks) ? data.tasks : [];
      const idx = tasks.findIndex((t) => t.id === taskId);
      if (idx !== -1) {
        tasks[idx].completed = true;
        tasks[idx].completedAt = Date.now();
        await ext.storage.local.set({ tasks });
        await syncAll();
      }
    }
    ext.notifications.clear(notifId);
  });
}

ext.notifications.onClicked.addListener(async (notifId) => {
  if (notifId.startsWith(NOTIF_PREFIX)) {
    const taskId = notifId.slice(NOTIF_PREFIX.length);
    await ext.alarms.clear(`${REPEAT_PREFIX}${taskId}`);
  }
  ext.notifications.clear(notifId);
});

ext.notifications.onClosed.addListener(async (notifId, byUser) => {
  if (byUser && notifId.startsWith(NOTIF_PREFIX)) {
    const taskId = notifId.slice(NOTIF_PREFIX.length);
    await ext.alarms.clear(`${REPEAT_PREFIX}${taskId}`);
  }
});

ext.runtime.onInstalled.addListener(syncAll);
ext.runtime.onStartup.addListener(syncAll);

ext.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.tasks || changes.settings) {
    syncAll();
  }
});

const pendingExportUrls = new Map();

function cleanupExportUrl(downloadId) {
  const url = pendingExportUrls.get(downloadId);
  if (url) {
    pendingExportUrls.delete(downloadId);
    URL.revokeObjectURL(url);
  }
}

if (ext.downloads && ext.downloads.onChanged) {
  ext.downloads.onChanged.addListener((delta) => {
    if (!delta || !delta.state) return;
    if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
      cleanupExportUrl(delta.id);
    }
  });
}

async function exportTasksJson(filename, json) {
  if (!ext.downloads || typeof ext.downloads.download !== 'function') {
    return { ok: false, unsupported: true };
  }
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    const downloadId = await ext.downloads.download({
      url,
      filename,
      saveAs: true
    });
    pendingExportUrls.set(downloadId, url);
    setTimeout(() => cleanupExportUrl(downloadId), 5 * 60 * 1000);
    return { ok: true, downloadId };
  } catch (err) {
    URL.revokeObjectURL(url);
    const msgText = String((err && err.message) || err || '').toLowerCase();
    const canceled = msgText.includes('cancel');
    return { ok: false, canceled, error: msgText };
  }
}

ext.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === 'SYNC_ALL' || msg.type === 'SYNC_BADGE') {
    syncAll().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'EXPORT_TASKS' && typeof msg.json === 'string' && typeof msg.filename === 'string') {
    exportTasksJson(msg.filename, msg.json).then((res) => sendResponse(res));
    return true;
  }
});
