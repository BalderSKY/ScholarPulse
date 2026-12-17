package com.mobileapps.hfpaperpulse;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import java.util.Calendar;

/**
 * Local-First daily research briefing scheduler & Android NotificationChannel poster.
 * Works on every user's phone with zero central push server or account sign-in.
 */
public class DailyPushReceiver extends BroadcastReceiver {
    private static final String TAG = "ScholarPulsePush";
    public static final String CHANNEL_ID = "scholarpulse_daily_briefing";
    public static final String ACTION_DAILY_PUSH = "com.mobileapps.hfpaperpulse.ACTION_DAILY_PUSH";
    public static final String EXTRA_ROUTE_HASH = "route_hash";
    private static final String PREFS_NAME = "scholarpulse_daily_push";
    private static final int ALARM_REQUEST_CODE = 3601;
    private static final int NOTIFICATION_ID_DAILY = 3602;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            scheduleNextFromPrefs(context);
            return;
        }
        if (ACTION_DAILY_PUSH.equals(action)) {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            if (!prefs.getBoolean("enabled", false)) {
                return;
            }
            boolean includeWeekends = prefs.getBoolean("includeWeekends", true);
            Calendar now = Calendar.getInstance();
            int dow = now.get(Calendar.DAY_OF_WEEK);
            boolean isWeekend = (dow == Calendar.SATURDAY || dow == Calendar.SUNDAY);
            if (includeWeekends || !isWeekend) {
                String title = prefs.getString("title", "ScholarPulse 每日科研情报已送达");
                String body = prefs.getString("body", "点击打开今日高权重前沿论文与开源项目简报。");
                showNotification(context, title, body, "#/");
            }
            // Automatically arm the next scheduled slot
            scheduleNextFromPrefs(context);
        }
    }

    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "每日科研情报推送",
                NotificationManager.IMPORTANCE_DEFAULT
        );
        ch.setDescription("按你在 ScholarPulse 中设置的每日时间推送高权重论文与开源简报");
        nm.createNotificationChannel(ch);
    }

    public static boolean hasNotificationPermission(Context context) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || !nm.areNotificationsEnabled()) {
            return false;
        }
        if (Build.VERSION.SDK_INT >= 33) {
            return context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    public static boolean showNotification(Context context, String title, String body, String routeHash) {
        if (!hasNotificationPermission(context)) {
            Log.w(TAG, "Notification permission not granted; skipping post");
            return false;
        }
        ensureChannel(context);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return false;

        Intent openIntent = new Intent(context, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (routeHash != null && !routeHash.isEmpty()) {
            openIntent.putExtra(EXTRA_ROUTE_HASH, routeHash);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(context, NOTIFICATION_ID_DAILY, openIntent, flags);

        String safeTitle = (title == null || title.trim().isEmpty()) ? "ScholarPulse 每日科研情报" : title.trim();
        String safeBody = (body == null || body.trim().isEmpty()) ? "点击查看今日高权重论文简报" : body.trim();

        Notification.Builder builder = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                ? new Notification.Builder(context, CHANNEL_ID)
                : new Notification.Builder(context);

        builder.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(safeTitle)
                .setContentText(safeBody.split("\\r?\\n")[0])
                .setStyle(new Notification.BigTextStyle().bigText(safeBody))
                .setAutoCancel(true)
                .setContentIntent(pi);

        nm.notify(NOTIFICATION_ID_DAILY, builder.build());
        return true;
    }

    public static long saveAndSchedule(
            Context context,
            boolean enabled,
            int hour,
            int minute,
            int secondHour,
            int secondMinute,
            boolean includeWeekends,
            String title,
            String body
    ) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
                .putBoolean("enabled", enabled)
                .putInt("hour", Math.max(0, Math.min(23, hour)))
                .putInt("minute", Math.max(0, Math.min(59, minute)))
                .putInt("secondHour", secondHour >= 0 && secondHour <= 23 ? secondHour : -1)
                .putInt("secondMinute", secondMinute >= 0 && secondMinute <= 59 ? secondMinute : -1)
                .putBoolean("includeWeekends", includeWeekends)
                .putString("title", title == null ? "" : title)
                .putString("body", body == null ? "" : body)
                .apply();
        return scheduleNextFromPrefs(context);
    }

    public static long scheduleNextFromPrefs(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return -1L;

        Intent alarmIntent = new Intent(context, DailyPushReceiver.class);
        alarmIntent.setAction(ACTION_DAILY_PUSH);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getBroadcast(context, ALARM_REQUEST_CODE, alarmIntent, flags);

        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.getBoolean("enabled", false)) {
            am.cancel(pi);
            return 0L;
        }

        int hour = prefs.getInt("hour", 8);
        int minute = prefs.getInt("minute", 30);
        int secondHour = prefs.getInt("secondHour", -1);
        int secondMinute = prefs.getInt("secondMinute", -1);
        boolean includeWeekends = prefs.getBoolean("includeWeekends", true);

        long nextMs = computeNextTriggerMs(hour, minute, secondHour, secondMinute, includeWeekends);
        if (nextMs <= 0L) return -1L;

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, nextMs, pi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, nextMs, pi);
            }
            return nextMs;
        } catch (Exception e) {
            Log.w(TAG, "Failed to schedule daily push alarm", e);
            return -1L;
        }
    }

    private static long computeNextTriggerMs(
            int hour,
            int minute,
            int secondHour,
            int secondMinute,
            boolean includeWeekends
    ) {
        long nowMs = System.currentTimeMillis();
        long best = Long.MAX_VALUE;
        int[][] slots = (secondHour >= 0 && secondMinute >= 0)
                ? new int[][]{{hour, minute}, {secondHour, secondMinute}}
                : new int[][]{{hour, minute}};

        for (int dayOffset = 0; dayOffset <= 7; dayOffset++) {
            for (int[] slot : slots) {
                Calendar cal = Calendar.getInstance();
                cal.add(Calendar.DAY_OF_YEAR, dayOffset);
                cal.set(Calendar.HOUR_OF_DAY, slot[0]);
                cal.set(Calendar.MINUTE, slot[1]);
                cal.set(Calendar.SECOND, 0);
                cal.set(Calendar.MILLISECOND, 0);
                int dow = cal.get(Calendar.DAY_OF_WEEK);
                if (!includeWeekends && (dow == Calendar.SATURDAY || dow == Calendar.SUNDAY)) {
                    continue;
                }
                long candidate = cal.getTimeInMillis();
                if (candidate > nowMs + 5000L && candidate < best) {
                    best = candidate;
                }
            }
            if (best < Long.MAX_VALUE) {
                return best;
            }
        }
        return -1L;
    }
}
