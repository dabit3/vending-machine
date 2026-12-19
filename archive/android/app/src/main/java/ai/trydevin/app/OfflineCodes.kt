package ai.trydevin.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class OfflineCodes(context: Context) {
    private val preferences = context.getSharedPreferences("offline_codes", Context.MODE_PRIVATE)

    @Synchronized
    fun read(sessionId: String): JsonElement? = runCatching {
        val slot = slot(sessionId)
        if (preferences.getString("owner", null) != slot) return null
        val data = Base64.decode(preferences.getString("codes", null) ?: return null, Base64.NO_WRAP)
        if (data.size <= IV_BYTES) return null
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data.copyOfRange(0, IV_BYTES)))
        cipher.updateAAD(slot.toByteArray())
        Json.parseToJsonElement(cipher.doFinal(data.copyOfRange(IV_BYTES, data.size)).decodeToString())
    }.getOrNull()

    @Synchronized
    fun write(sessionId: String, value: JsonElement) {
        runCatching {
            val slot = slot(sessionId)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key())
            check(cipher.iv.size == IV_BYTES)
            cipher.updateAAD(slot.toByteArray())
            val encoded = Base64.encodeToString(cipher.iv + cipher.doFinal(value.toString().toByteArray()), Base64.NO_WRAP)
            preferences.edit().putString("owner", slot).putString("codes", encoded).apply()
        }
    }

    @Synchronized
    fun clear() { preferences.edit().clear().apply() }

    private fun slot(sessionId: String) = Base64.encodeToString(
        MessageDigest.getInstance("SHA-256").digest("${BuildConfig.CONVEX_URL}:$sessionId".toByteArray()),
        Base64.NO_WRAP,
    )

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build())
        }.generateKey()
    }

    private companion object {
        const val ALIAS = "try_devin_my_codes"
        const val IV_BYTES = 12
        const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
