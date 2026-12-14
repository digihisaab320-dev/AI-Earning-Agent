package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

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

    private fun completeBookChapters() =
        (1..4).map { index -> "Chapter $index" to (1..700).joinToString(" ") { "useful$it" } }

    @Test fun acceptsCompleteEbookContentBeforeExport() {
        ArtifactExporter.validateBookContent(
            "Practical Guide", "A complete step-by-step guide", "Independent learners",
            "A detailed practical guide.", completeBookChapters(),
            listOf("Verify references manually before publication.")
        )
    }

    @Test fun rejectsEbookWithIncompleteChapterOrMissingSourcesBeforeExport() {
        val shortChapters = completeBookChapters().toMutableList()
        shortChapters[0] = "Chapter 1" to (1..699).joinToString(" ") { "word$it" }
        org.junit.Assert.assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookContent(
                "Practical Guide", "A complete step-by-step guide", "Independent learners",
                "A detailed practical guide.", shortChapters, listOf("Verify manually.")
            )
        }
        org.junit.Assert.assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookContent(
                "Practical Guide", "A complete step-by-step guide", "Independent learners",
                "A detailed practical guide.", completeBookChapters(), emptyList()
            )
        }
    }

}
