package com.aruvi.tir.ui.mobile

import androidx.compose.runtime.Composable
import com.aruvi.tir.ui.theme.TelePlayMobileTheme

@Composable
fun MobileApp(
    startDestination: String = "login",
    isLoggedIn: Boolean = true,
    deepLinkUrl: String? = null,
    deepLinkSeq: Int = 0,
) {
    TelePlayMobileTheme {
        MobileScaffold(
            startDestination = startDestination,
            isLoggedIn = isLoggedIn,
            deepLinkUrl = deepLinkUrl,
            deepLinkSeq = deepLinkSeq,
        )
    }
}


