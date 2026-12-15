package com.myearning.ai

import org.json.JSONArray
import org.json.JSONObject

/** Fail-closed provenance checks for third-party media; this does not grant rights. */
internal object MediaLicenseGate {
    data class Result(val accepted: Boolean, val checkedAssets: Int, val message: String)

    fun validate(assets: JSONArray?): Result {
        if (assets == null || assets.length() == 0) {
            return Result(true, 0, "No third-party media requested; use original generated visuals only.")
        }
        for (index in 0 until assets.length()) {
            val asset = assets.optJSONObject(index)
                ?: return Result(false, index, "Media asset ${'$'}{index + 1} has an invalid manifest entry.")
            val required = listOf("sourceUrl", "creator", "provider", "assetId", "retrievedAt", "licenseName", "licenseVersion")
            val missing = required.filter { asset.optString(it).isBlank() }
            if (missing.isNotEmpty()) return Result(false, index, "Media asset ${'$'}{index + 1} is missing provenance: ${'$'}{missing.joinToString()}.")
            if (!asset.optString("sourceUrl").startsWith("https://", ignoreCase = true))
                return Result(false, index, "Media asset ${'$'}{index + 1} has no secure source URL.")
            if (!asset.optBoolean("commercialUse", false) || !asset.optBoolean("modificationsAllowed", false))
                return Result(false, index, "Media asset ${'$'}{index + 1} lacks verified commercial-use or editing permission.")
            if (asset.optBoolean("attributionRequired", true) && asset.optString("attributionText").isBlank())
                return Result(false, index, "Media asset ${'$'}{index + 1} requires attribution, but its credit text is missing.")
            if (!asset.optBoolean("licenseVerified", false))
                return Result(false, index, "Media asset ${'$'}{index + 1} license is unverified; use original graphics or a verified asset.")
        }
        return Result(true, assets.length(), "Verified provenance recorded for ${'$'}{assets.length()} media asset(s).")
    }

    fun validateArtifact(output: JSONObject): Result = validate(output.optJSONArray("mediaAssets"))
}
