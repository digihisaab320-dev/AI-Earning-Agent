package com.myearning.ai

import org.json.JSONArray
import org.json.JSONObject

/** Fail-closed provenance checks for third-party media; this does not grant rights. */
internal object MediaLicenseGate {
    data class Asset(
        val sourceUrl: String,
        val creator: String,
        val provider: String,
        val assetId: String,
        val retrievedAt: String,
        val licenseName: String,
        val licenseVersion: String,
        val commercialUse: Boolean,
        val modificationsAllowed: Boolean,
        val attributionRequired: Boolean,
        val attributionText: String,
        val licenseVerified: Boolean
    )

    data class Result(val accepted: Boolean, val checkedAssets: Int, val message: String)

    fun validateAssets(assets: List<Asset>): Result {
        if (assets.isEmpty()) {
            return Result(true, 0, "No third-party media requested; use original generated visuals only.")
        }
        for ((index, asset) in assets.withIndex()) {
            val missing = listOf(
                "sourceUrl" to asset.sourceUrl,
                "creator" to asset.creator,
                "provider" to asset.provider,
                "assetId" to asset.assetId,
                "retrievedAt" to asset.retrievedAt,
                "licenseName" to asset.licenseName,
                "licenseVersion" to asset.licenseVersion
            ).filter { it.second.isBlank() }.map { it.first }
            if (missing.isNotEmpty()) {
                return Result(false, index, "Media asset ${index + 1} is missing provenance: ${missing.joinToString()}.")
            }
            if (!asset.sourceUrl.startsWith("https://", ignoreCase = true)) {
                return Result(false, index, "Media asset ${index + 1} has no secure source URL.")
            }
            if (!asset.commercialUse || !asset.modificationsAllowed) {
                return Result(false, index, "Media asset ${index + 1} lacks verified commercial-use or editing permission.")
            }
            if (asset.attributionRequired && asset.attributionText.isBlank()) {
                return Result(false, index, "Media asset ${index + 1} requires attribution, but its credit text is missing.")
            }
            if (!asset.licenseVerified) {
                return Result(false, index, "Media asset ${index + 1} license is unverified; use original graphics or a verified asset.")
            }
        }
        return Result(true, assets.size, "Verified provenance recorded for ${assets.size} media asset(s).")
    }

    fun validate(assets: JSONArray?): Result {
        if (assets == null || assets.length() == 0) return validateAssets(emptyList())
        val parsed = ArrayList<Asset>(assets.length())
        for (index in 0 until assets.length()) {
            val item = assets.optJSONObject(index)
                ?: return Result(false, index, "Media asset ${index + 1} has an invalid manifest entry.")
            parsed += Asset(
                sourceUrl = item.optString("sourceUrl"),
                creator = item.optString("creator"),
                provider = item.optString("provider"),
                assetId = item.optString("assetId"),
                retrievedAt = item.optString("retrievedAt"),
                licenseName = item.optString("licenseName"),
                licenseVersion = item.optString("licenseVersion"),
                commercialUse = item.optBoolean("commercialUse", false),
                modificationsAllowed = item.optBoolean("modificationsAllowed", false),
                attributionRequired = item.optBoolean("attributionRequired", true),
                attributionText = item.optString("attributionText"),
                licenseVerified = item.optBoolean("licenseVerified", false)
            )
        }
        return validateAssets(parsed)
    }

    fun validateArtifact(output: JSONObject): Result = validate(output.optJSONArray("mediaAssets"))
}
