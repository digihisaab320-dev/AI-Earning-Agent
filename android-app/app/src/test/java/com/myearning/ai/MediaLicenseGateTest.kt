package com.myearning.ai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaLicenseGateTest {
    @Test fun noThirdPartyAssetsAllowsOriginalGraphics() {
        val result = MediaLicenseGate.validateAssets(emptyList())
        assertTrue(result.accepted)
        assertTrue(result.checkedAssets == 0)
    }

    @Test fun rejectsMissingProvenance() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(sourceUrl = "https://example.com/a.mp4", creator = "")))
        assertFalse(result.accepted)
    }

    @Test fun rejectsUnverifiedOrNonCommercialLicense() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(commercialUse = false)))
        assertFalse(result.accepted)
        val unverified = MediaLicenseGate.validateAssets(listOf(asset(licenseVerified = false)))
        assertFalse(unverified.accepted)
    }

    @Test fun rejectsMissingRequiredAttribution() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(attributionRequired = true, attributionText = "")))
        assertFalse(result.accepted)
    }

    @Test fun acceptsCompleteVerifiedCommercialAssetManifest() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(attributionRequired = false)))
        assertTrue(result.accepted)
        assertTrue(result.checkedAssets == 1)
    }

    private fun asset(
        sourceUrl: String = "https://example.com/a.mp4",
        creator: String = "Creator",
        commercialUse: Boolean = true,
        licenseVerified: Boolean = true,
        attributionRequired: Boolean = false,
        attributionText: String = ""
    ) = MediaLicenseGate.Asset(
        sourceUrl = sourceUrl,
        creator = creator,
        provider = "Provider",
        assetId = "asset-1",
        retrievedAt = "2026-12-16",
        licenseName = "Example License",
        licenseVersion = "1",
        commercialUse = commercialUse,
        modificationsAllowed = true,
        attributionRequired = attributionRequired,
        attributionText = attributionText,
        licenseVerified = licenseVerified
    )
}
