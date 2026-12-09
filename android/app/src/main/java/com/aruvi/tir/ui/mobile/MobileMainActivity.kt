package com.aruvi.tir.ui.mobile

import android.content.Intent
import android.os.Bundle
import androidx.fragment.app.FragmentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.aruvi.tir.data.repository.AuthRepository
import com.aruvi.tir.ui.DeepLinks
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject
import androidx.activity.enableEdgeToEdge

@AndroidEntryPoint
class MobileMainActivity : FragmentActivity() {

    @Inject
    lateinit var authRepository: AuthRepository

    // aruvi://watch/<hash> — set from the launch intent and any later intents
    // (launchMode=singleTask), consumed by MobileScaffold once signed in.
    // deepLinkSeq distinguishes repeated deliveries of the same link
    // (equal-String state assignment alone would be a no-op).
    private var deepLinkUrl by mutableStateOf<String?>(null)
    private var deepLinkSeq by mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        deepLinkUrl = DeepLinks.streamUrl(intent)
        enableEdgeToEdge()
        setContent {
            val context = LocalContext.current
            // Remembered as a stable list: previously a fresh array was built
            // on every recomposition, so remember(permissions) below always
            // missed and re-ran the permission filtering. Permission set is
            // fixed for the process lifetime (depends only on SDK level).
            val permissions = remember {
                // Cast discovery needs NEARBY_WIFI_DEVICES (13+) or FINE_LOCATION (12 and below)
                val castPermission = if (android.os.Build.VERSION.SDK_INT >= 33) {
                    android.Manifest.permission.NEARBY_WIFI_DEVICES
                } else {
                    android.Manifest.permission.ACCESS_FINE_LOCATION
                }
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
                    listOf(
                        android.Manifest.permission.READ_MEDIA_IMAGES,
                        android.Manifest.permission.READ_MEDIA_VIDEO,
                        android.Manifest.permission.READ_MEDIA_AUDIO,
                        android.Manifest.permission.POST_NOTIFICATIONS,
                        castPermission
                    )
                } else {
                    listOf(
                        android.Manifest.permission.READ_EXTERNAL_STORAGE,
                        android.Manifest.permission.WRITE_EXTERNAL_STORAGE,
                        castPermission
                    )
                }
            }

            // Only request permissions that haven't been granted yet, so we
            // don't re-prompt for things the user already allowed.
            val pendingPermissions = remember(permissions) {
                permissions.filter { context.checkSelfPermission(it) != android.content.pm.PackageManager.PERMISSION_GRANTED }
                    .toTypedArray()
            }

            // rememberSaveable so a config change (rotation) doesn't re-launch
            // the request while the first dialog is still up.
            var requestedThisSession by rememberSaveable { mutableStateOf(false) }

            val launcher = androidx.activity.compose.rememberLauncherForActivityResult(
                androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()
            ) { }

            LaunchedEffect(Unit) {
                if (!requestedThisSession && pendingPermissions.isNotEmpty()) {
                    requestedThisSession = true
                    launcher.launch(pendingPermissions)
                }
            }

            val isLoggedIn by authRepository.isLoggedIn.collectAsStateWithLifecycle(initialValue = false)
            val startDestination = if (isLoggedIn) "dashboard" else "login"

            MobileApp(
                startDestination = startDestination,
                isLoggedIn = isLoggedIn,
                deepLinkUrl = deepLinkUrl,
                deepLinkSeq = deepLinkSeq,
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        deepLinkUrl = DeepLinks.streamUrl(intent)
        if (deepLinkUrl != null) deepLinkSeq++
    }
}
