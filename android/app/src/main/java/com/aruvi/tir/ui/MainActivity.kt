package com.aruvi.tir.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.fragment.app.FragmentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.navigation.compose.rememberNavController
import com.aruvi.tir.data.repository.AuthRepository
import com.aruvi.tir.ui.navigation.NavGraph
import com.aruvi.tir.ui.theme.TelePlayTheme
import com.aruvi.tir.ui.theme.TVBackground
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

/**
 * Main Activity for TelePlay.
 * Serves as the entry point and hosts the Compose navigation.
 */
@AndroidEntryPoint
class MainActivity : FragmentActivity() {

    @Inject
    lateinit var authRepository: AuthRepository

    // aruvi://watch/<hash> — public share link, handled once signed in.
    // The sequence distinguishes repeated deliveries of the SAME link:
    // reassigning an equal String to snapshot state is a no-op, so without
    // it a second tap on an already-consumed link did nothing.
    private var deepLinkUrl by mutableStateOf<String?>(null)
    private var deepLinkSeq by mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        deepLinkUrl = DeepLinks.streamUrl(intent)

        setContent {
            TelePlayTheme {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = TVBackground
                ) {
                    val navController = rememberNavController()
                    NavGraph(
                        navController = navController,
                        authRepository = authRepository,
                        deepLinkUrl = deepLinkUrl,
                        deepLinkSeq = deepLinkSeq,
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        deepLinkUrl = DeepLinks.streamUrl(intent)
        if (deepLinkUrl != null) deepLinkSeq++
    }
}
