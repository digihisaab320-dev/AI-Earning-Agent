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
        assertFalse(MediaLicenseGate.validateAssets(listOf(asset(commercialUse = false))).accepted)
        assertFalse(MediaLicenseGate.validateAssets(listOf(asset(licenseVerified = false))).accepted)
        assertFalse(MediaLicenseGate.validateAssets(listOf(asset(licenseName = "CC BY-NC 4.0"))).accepted)
        assertFalse(MediaLicenseGate.validateAssets(listOf(asset(licenseName = "CC BY-SA 4.0"))).accepted)
    }

    @Test fun rejectsMissingRequiredAttribution() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(attributionRequired = true, attributionText = "")))
        assertFalse(result.accepted)
    }

    @Test fun acceptsOnlyTraceableWikimediaCcByAndPublicDomainAssets() {
        val ccBy = MediaLicenseGate.validateAssets(listOf(asset()))
        assertTrue(ccBy.accepted)
        assertTrue(ccBy.checkedAssets == 1)
        val publicDomain = MediaLicenseGate.validateAssets(listOf(asset(
            licenseName = "Public domain",
            licenseVersion = "Public Domain",
            licenseUrl = "",
            attributionRequired = false,
            attributionText = ""
        )))
        assertTrue(publicDomain.accepted)
    }


    @Test fun acceptsTraceableOpenverseCommercialUseAssets() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(
            sourceUrl = "https://source.example.org/open-license-image/123",
            provider = "Openverse",
            assetId = "openverse-123",
            attributionText = "Creator | Title | CC BY 4.0 | https://creativecommons.org/licenses/by/4.0/ | https://source.example.org/open-license-image/123"
        )))
        assertTrue(result.accepted)
    }

    @Test fun acceptsPixabayContentLicenseSeparatelyAndFlagsThirdPartyRightsReview() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(
            sourceUrl = "https://pixabay.com/photos/golden-retriever-dog-98765/",
            provider = "Pixabay",
            assetId = "98765",
            licenseName = "Pixabay Content License",
            licenseVersion = "2026-10-20",
            licenseUrl = "https://pixabay.com/service/license-summary/",
            attributionRequired = false,
            attributionText = "Creator One via Pixabay",
            rightsReviewRequired = true
        )))
        assertTrue(result.accepted)
        assertTrue(result.message.contains("trademarks"))
    }

    @Test fun rejectsPixabayAssetsWithUnknownLicenseVersionOrUntraceableSource() {
        assertFalse(MediaLicenseGate.validateAssets(listOf(asset(
            sourceUrl = "https://pixabay.com/photos/sample-123/",
            provider = "Pixabay",
            assetId = "123",
            licenseName = "Pixabay Content License",
            licenseVersion = "unknown",
            licenseUrl = "https://pixabay.com/service/license-summary/",
            attributionRequired = false
        ))).accepted)
        assertFalse(MediaLicenseGate.validateAssets(listOf(asset(
            sourceUrl = "https://example.com/sample",
            provider = "Pixabay",
            assetId = "123",
            licenseName = "Pixabay Content License",
            licenseVersion = "2026-10-20",
            licenseUrl = "https://pixabay.com/service/license-summary/",
            attributionRequired = false
        ))).accepted)
    }


    @Test fun acceptsTraceableApacheLicensedFluxKleinVisuals() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(
            sourceUrl = "https://huggingface.co/black-forest-labs/FLUX.2-klein-4B",
            provider = "FLUX.2 Klein 4B",
            assetId = "account-1/flux/scene.png",
            attributionRequired = false,
            attributionText = "FLUX.2 Klein 4B by Black Forest Labs | Apache-2.0",
            licenseName = "Apache-2.0",
            licenseVersion = "2.0",
            licenseUrl = "https://www.apache.org/licenses/LICENSE-2.0"
        )))
        assertTrue(result.accepted)
    }

    @Test fun acceptsTraceableCommercialUseApprovedAiHordeModelVisuals() {
        val result = MediaLicenseGate.validateAssets(listOf(asset(
            sourceUrl = "https://aihorde.net/api/v2/generate/status/12345678-1234-1234-1234-123456789012",
            provider = "AI Horde",
            assetId = "12345678-1234-1234-1234-123456789012",
            attributionText = "AI Horde model: safe-model | Model license: Apache-2.0",
            licenseName = "AI Horde model license: Apache-2.0",
            licenseVersion = "model-reference-v2",
            licenseUrl = "https://models.aihorde.net/api/model_references/v2/licensing/models/image_generation/safe-model"
        )))
        assertTrue(result.accepted)
    }

    private fun asset(
        sourceUrl: String = "https://commons.wikimedia.org/wiki/File:sample.jpg",
        creator: String = "Creator",
        provider: String = "Wikimedia Commons",
        assetId: String = "File:sample.jpg",
        commercialUse: Boolean = true,
        licenseVerified: Boolean = true,
        attributionRequired: Boolean = true,
        attributionText: String = "Creator | File:sample.jpg | CC BY 4.0 | https://creativecommons.org/licenses/by/4.0/ | https://commons.wikimedia.org/wiki/File:sample.jpg",
        licenseName: String = "CC BY 4.0",
        licenseVersion: String = "4.0",
        licenseUrl: String = "https://creativecommons.org/licenses/by/4.0/",
        rightsReviewRequired: Boolean = false
    ) = MediaLicenseGate.Asset(
        sourceUrl = sourceUrl,
        creator = creator,
        provider = provider,
        assetId = assetId,
        retrievedAt = "2026-12-16T00:00:00.000Z",
        licenseName = licenseName,
        licenseVersion = licenseVersion,
        licenseUrl = licenseUrl,
        commercialUse = commercialUse,
        modificationsAllowed = true,
        attributionRequired = attributionRequired,
        attributionText = attributionText,
        licenseVerified = licenseVerified,
        rightsReviewRequired = rightsReviewRequired
    )
}
