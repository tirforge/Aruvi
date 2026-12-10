package com.aruvi.tir.ui.components

import android.content.Context
import android.media.AudioManager
import android.view.SoundEffectConstants

/**
 * TV navigation sounds using the system sound pool (zero assets).
 */
object TvSound {

    // Cached after first lookup: focus gains fire this per traversed card,
    // and getSystemService is a binder-backed lookup on the main thread.
    @Volatile
    private var audioManager: AudioManager? = null

    /** Played when a card gains focus. */
    fun navigate(context: Context) = play(context, SoundEffectConstants.NAVIGATION_RIGHT)

    /** Played when a card is pressed (DPad center). */
    fun click(context: Context) = play(context, SoundEffectConstants.CLICK)

    private fun play(context: Context, constant: Int) {
        runCatching {
            val manager = audioManager
                ?: (context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)
                    ?.also { audioManager = it }
            manager?.playSoundEffect(constant)
        }
    }
}
