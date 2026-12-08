package com.myearning.ai

import java.math.BigDecimal
import java.math.RoundingMode
import java.util.Locale

/**
 * Pure input validation shared by the finance UI and JVM unit tests.
 * Amounts are stored as positive minor units; the entry type determines their accounting meaning.
 */
object FinanceInputValidator {
    fun amountToMinorUnits(input: String): Long? = try {
        val value = BigDecimal(input.trim())
        if (value.signum() <= 0) null
        else value.movePointRight(2).setScale(0, RoundingMode.HALF_UP).longValueExact()
    } catch (_: Exception) {
        null
    }

    fun currencyCode(input: String): String? {
        val code = input.trim().uppercase(Locale.US)
        return code.takeIf { it.matches(Regex("[A-Z]{3}")) }
    }
}
