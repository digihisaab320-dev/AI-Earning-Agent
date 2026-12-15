package com.myearning.ai

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaLicenseGateTest {
    @Test fun noThirdPartyAssetsAllowsOriginalGraphics() {
        val result = MediaLicenseGate.validate(null)
        assertTrue(result.accepted)
        assertTrue(result.checkedAssets == 0)
    }

    @Test fun rejectsMissingProvenance() {
        val result = MediaLicenseGate.validate(JSONArray().put(JSONObject().put("sourceUrl", "https://example.com/a.mp4")))
        assertFalse(result.accepted)
    }

    @Test fun rejectsUnverifiedOrNonCommercialLicense() {
        val asset = JSONObject()
            .put("sourceUrl", "https://example.com/a.mp4")
            .put("creator", "Creator")
            .put("provider", "Provider")
            .put("assetId", "asset-1")
            .put("retrievedAt", "2026-12-16")
            .put("licenseName", "Example License")
            .put("licenseVersion", "1")
            .put("commercialUse", false)
            .put("modificationsAllowed", true)
            .put("licenseVerified", true)
        assertFalse(MediaLicenseGate.validate(JSONArray().put(asset)).accepted)
    }

    @Test fun acceptsCompleteVerifiedCommercialAssetManifest() {
        val asset = JSONObject()
            .put("sourceUrl", "https://example.com/a.mp4")
            .put("creator", "Creator")
            .put("provider", "Provider")
            .put("assetId", "asset-1")
            .put("retrievedAt", "2026-12-16")
            .put("licenseName", "Example License")
            .put("licenseVersion", "1")
            .put("commercialUse", true)
            .put("modificationsAllowed", true)
            .put("licenseVerified", true)
            .put("attributionRequired", false)
        assertTrue(MediaLicenseGate.validate(JSONArray().put(asset)).accepted)
    }
}
