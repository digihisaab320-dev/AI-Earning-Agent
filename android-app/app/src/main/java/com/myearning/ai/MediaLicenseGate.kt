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
        val licenseUrl: String,
        val commercialUse: Boolean,
        val modificationsAllowed: Boolean,
        val attributionRequired: Boolean,
        val attributionText: String,
        val licenseVerified: Boolean,
        val rightsReviewRequired: Boolean = false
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
            val traceableSource = when (asset.provider) {
                "Wikimedia Commons" -> asset.sourceUrl.startsWith("https://commons.wikimedia.org/wiki/File:", ignoreCase = true) &&
                    asset.assetId.startsWith("File:", ignoreCase = true)
                "Openverse" -> asset.sourceUrl.startsWith("https://", ignoreCase = true) &&
                    asset.assetId.isNotBlank()
                "Pixabay" -> asset.sourceUrl.startsWith("https://pixabay.com/", ignoreCase = true) &&
                    asset.assetId.all { it.isDigit() }
                "FLUX.2 Klein 4B" -> asset.sourceUrl == "https://huggingface.co/black-forest-labs/FLUX.2-klein-4B" &&
                    asset.assetId.isNotBlank()
                "AI Horde" -> asset.sourceUrl.startsWith("https://aihorde.net/api/v2/generate/status/", ignoreCase = true) &&
                    asset.assetId.isNotBlank()
                else -> false
            }
            if (!traceableSource) {
                return Result(false, index, "Media asset ${index + 1} is not a traceable approved media source.")
            }
            val allowedLicense = when (asset.licenseName) {
                "CC0 1.0" -> asset.licenseVersion == "1.0" &&
                    asset.licenseUrl.startsWith("https://creativecommons.org/publicdomain/zero/1.0")
                "CC BY 4.0" -> asset.licenseVersion == "4.0" && asset.attributionRequired &&
                    asset.licenseUrl.startsWith("https://creativecommons.org/licenses/by/4.0")
                "Public domain" -> asset.licenseVersion == "Public Domain" &&
                    (asset.licenseUrl.isBlank() || asset.licenseUrl.startsWith("https://creativecommons.org/publicdomain/mark/1.0"))
                "Pixabay Content License" -> asset.licenseVersion == "2026-10-20" &&
                    !asset.attributionRequired &&
                    asset.licenseUrl == "https://pixabay.com/service/license-summary/"
                "Apache-2.0" -> asset.provider == "FLUX.2 Klein 4B" &&
                    asset.licenseVersion == "2.0" &&
                    asset.licenseUrl == "https://www.apache.org/licenses/LICENSE-2.0"
                else -> asset.provider == "AI Horde" &&
                    asset.licenseName.startsWith("AI Horde model license: ") &&
                    asset.licenseVersion == "model-reference-v2" &&
                    asset.licenseUrl.startsWith("https://models.aihorde.net/api/model_references/v2/licensing/models/image_generation/")
            }
            if (!allowedLicense) {
                return Result(false, index, "Media asset ${index + 1} uses an unsupported or incompatible license.")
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
        val pixabayReview = assets.any { it.provider == "Pixabay" && it.rightsReviewRequired }
        return Result(true, assets.size, if (pixabayReview)
            "Verified Pixabay license recorded. Before publishing, review visible trademarks, recognizable people, and third-party rights."
        else "Verified provenance recorded for ${assets.size} media asset(s).")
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
                licenseUrl = item.optString("licenseUrl"),
                commercialUse = item.optBoolean("commercialUse", false),
                modificationsAllowed = item.optBoolean("modificationsAllowed", false),
                attributionRequired = item.optBoolean("attributionRequired", true),
                attributionText = item.optString("attributionText"),
                licenseVerified = item.optBoolean("licenseVerified", false),
                rightsReviewRequired = item.optBoolean("rightsReviewRequired", false)
            )
        }
        return validateAssets(parsed)
    }

    fun validateArtifact(output: JSONObject): Result = validate(output.optJSONArray("mediaAssets"))
}
