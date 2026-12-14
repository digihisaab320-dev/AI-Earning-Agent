package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.json.JSONArray
import org.json.JSONObject

class FinanceInputValidatorTest {
    @Test fun parsesWholeAndDecimalAmountsIntoMinorUnits() {
        assertEquals(1234L, FinanceInputValidator.amountToMinorUnits("12.34"))
        assertEquals(700L, FinanceInputValidator.amountToMinorUnits("7"))
    }

    @Test fun roundsThirdDecimalPlaceHalfUp() {
        assertEquals(124L, FinanceInputValidator.amountToMinorUnits("1.235"))
        assertEquals(123L, FinanceInputValidator.amountToMinorUnits("1.234"))
    }

    @Test fun rejectsNonPositiveMalformedAndOverflowAmounts() {
        assertNull(FinanceInputValidator.amountToMinorUnits("0"))
        assertNull(FinanceInputValidator.amountToMinorUnits("-2.50"))
        assertNull(FinanceInputValidator.amountToMinorUnits("not-a-number"))
        assertNull(FinanceInputValidator.amountToMinorUnits("999999999999999999999999999999999"))
    }

    @Test fun normalizesThreeLetterCurrencyCodes() {
        assertEquals("SAR", FinanceInputValidator.currencyCode("sar"))
        assertEquals("USD", FinanceInputValidator.currencyCode(" USD "))
    }

    @Test fun rejectsInvalidCurrencyCodes() {
        assertNull(FinanceInputValidator.currencyCode(""))
        assertNull(FinanceInputValidator.currencyCode("US"))
        assertNull(FinanceInputValidator.currencyCode("US$"))
    }
    private fun completeBook(): JSONObject {
        val chapters = JSONArray()
        repeat(4) { index ->
            chapters.put(JSONObject().put("title", "Chapter ${index + 1}").put("body", (1..700).joinToString(" ") { "useful$it" }))
        }
        return JSONObject()
            .put("title", "Practical Guide")
            .put("subtitle", "A complete step-by-step guide")
            .put("audience", "Independent learners")
            .put("summary", "A detailed practical guide.")
            .put("chapters", chapters)
            .put("sourceNotes", JSONArray().put("Verify references manually before publication."))
    }

    @Test fun acceptsCompleteEbookContentBeforeExport() {
        ArtifactExporter.validateBookOutput(completeBook())
    }

    @Test fun rejectsEbookWithIncompleteChapterOrMissingSourcesBeforeExport() {
        val shortChapter = completeBook()
        shortChapter.getJSONArray("chapters").getJSONObject(0).put("body", (1..699).joinToString(" ") { "word$it" })
        org.junit.Assert.assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookOutput(shortChapter)
        }
        val noSources = completeBook().put("sourceNotes", JSONArray())
        org.junit.Assert.assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookOutput(noSources)
        }
    }

}
