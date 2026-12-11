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
}
