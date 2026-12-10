package com.familyscheduler.nativeapp

import android.Manifest
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class FamilyMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        if (FirebaseAuth.getInstance().currentUser != null) {
            FamilyRepository().registerPushToken()
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val quizReminder = QuizReminder.isQuiz(message.data["type"])
        if (quizReminder && !QuizReminder.canDisplay(message.data, FirebaseAuth.getInstance().currentUser?.email)) return
        AlarmScheduler.createChannel(this)
        val title = message.notification?.title
            ?: message.data["title"]
            ?: "우리 가족 스케줄러"
        val body = message.notification?.body
            ?: message.data["body"]
            ?: "새로운 가족 알림이 있습니다."
        val notificationId = if (quizReminder) message.data["tag"].orEmpty().hashCode()
            else (System.currentTimeMillis() and 0x7fffffff).toInt()
        val launch = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (quizReminder) {
            launch.putExtra("type", message.data["type"])
            launch.putExtra("memberId", message.data["memberId"])
            launch.putExtra("quizDate", message.data["quizDate"])
            launch.putExtra("subject", message.data["subject"])
        }
        val open = PendingIntent.getActivity(
            this,
            notificationId,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(this, AlarmScheduler.CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setOnlyAlertOnce(quizReminder)
            .setContentIntent(open)
            .build()
        if (Build.VERSION.SDK_INT < 33 ||
            ActivityCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        ) {
            NotificationManagerCompat.from(this).notify(
                notificationId,
                notification,
            )
        }
    }
}
