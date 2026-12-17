package com.myearning.ai

import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Creates a small, dependency-free Office Open XML budgeting workbook.
 * All monetary cells are user-editable; formulas recalculate in compatible spreadsheet apps.
 */
internal object BudgetWorkbook {
    private fun xml(value: String): String = value
        .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        .replace("\"", "&quot;").replace("'", "&apos;")

    private fun textCell(ref: String, value: String, style: Int = 0) =
        """<c r="$ref" t="inlineStr" s="$style"><is><t xml:space="preserve">${xml(value)}</t></is></c>"""
    private fun numberCell(ref: String, value: Int, style: Int = 2) =
        """<c r="$ref" s="$style"><v>$value</v></c>"""
    private fun formulaCell(ref: String, formula: String, style: Int = 2, cachedValue: Int = 0) =
        """<c r="$ref" s="$style"><f>$formula</f><v>$cachedValue</v></c>"""
    private fun row(index: Int, vararg cells: String) =
        """<row r="$index"${if (index == 1) " ht=\"34\" customHeight=\"1\"" else ""}>${cells.joinToString("")}</row>"""
    private fun sheet(vararg rows: String) =
        """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" zoomScale="90"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="38" customWidth="1"/><col min="2" max="5" width="20" customWidth="1"/></cols><sheetFormatPr defaultRowHeight="22"/><sheetData>${rows.joinToString("")}</sheetData></worksheet>"""

    fun isBudgetKit(title: String, customerProblem: String = "", listingDescription: String = "", summary: String = ""): Boolean {
        val text = listOf(title, customerProblem, listingDescription, summary).joinToString(" ").lowercase()
        return "budget" in text || "budgeting" in text
    }

    private fun entries(): Map<String, String> {
        val dashboard = sheet(
            row(1, textCell("A1", "MONTHLY MONEY DASHBOARD", 3)),
            row(3, textCell("A3", "Metric", 1), textCell("B3", "Amount", 1)),
            row(4, textCell("A4", "Planned income"), formulaCell("B4", "'Monthly Budget'!B4", cachedValue = 4000)),
            row(5, textCell("A5", "Actual income"), formulaCell("B5", "'Monthly Budget'!C4", cachedValue = 0)),
            row(6, textCell("A6", "Planned expenses"), formulaCell("B6", "SUM('Monthly Budget'!B5:B10)", cachedValue = 2500)),
            row(7, textCell("A7", "Actual expenses"), formulaCell("B7", "SUM('Monthly Budget'!C5:C10)", cachedValue = 0)),
            row(8, textCell("A8", "Money remaining"), formulaCell("B8", "B5-B7", cachedValue = 0)),
            row(9, textCell("A9", "Under / over plan"), formulaCell("B9", "B6-B7", cachedValue = 2500)),
            row(10, textCell("A10", "Savings goals remaining"), formulaCell("B10", "SUM('Savings Goals'!D4:D8)", cachedValue = 5000)),
            row(12, textCell("A12", "Enter your own amounts on the other sheets. Formula cells update in compatible spreadsheet apps."))
        )
        val dashboardWithDataBars = dashboard.replace(
            "</sheetData></worksheet>",
            """</sheetData><conditionalFormatting sqref="B4:B10"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF4472C4"/></dataBar></cfRule></conditionalFormatting></worksheet>"""
        )
        val budgetRows = mutableListOf<String>()
        budgetRows += row(1, textCell("A1", "MONTHLY INCOME & EXPENSE PLAN", 3))
        budgetRows += row(3, textCell("A3", "Category", 1), textCell("B3", "Planned", 1), textCell("C3", "Actual", 1), textCell("D3", "Variance", 1))
        val categories = listOf("Income" to 4000, "Housing" to 1200, "Utilities" to 200, "Groceries" to 500, "Transport" to 250, "Health" to 100, "Other" to 250)
        categories.forEachIndexed { index, item ->
            val r = index + 4
            budgetRows += row(r, textCell("A$r", item.first), numberCell("B$r", item.second), numberCell("C$r", 0), formulaCell("D$r", "C$r-B$r", cachedValue = -item.second))
        }
        budgetRows += row(12, textCell("A12", "Planned expense total", 1), formulaCell("B12", "SUM(B5:B10)", 1, 2500), formulaCell("C12", "SUM(C5:C10)", 1, 0), formulaCell("D12", "C12-B12", 1, -2500))
        budgetRows += row(14, textCell("A14", "Replace the sample amounts with your own. Variance is Actual minus Planned."))
        val savingsRows = mutableListOf<String>()
        savingsRows += row(1, textCell("A1", "SAVINGS GOALS", 3))
        savingsRows += row(3, textCell("A3", "Goal", 1), textCell("B3", "Target", 1), textCell("C3", "Saved", 1), textCell("D3", "Remaining", 1))
        listOf("Emergency fund", "Travel", "Education", "Home", "Other").forEachIndexed { index, label ->
            val r = index + 4
            savingsRows += row(r, textCell("A$r", label), numberCell("B$r", 1000), numberCell("C$r", 0), formulaCell("D$r", "MAX(B$r-C$r,0)", cachedValue = 1000))
        }
        val debtRows = mutableListOf<String>()
        debtRows += row(1, textCell("A1", "DEBT & PAYMENT TRACKER", 3))
        debtRows += row(3, textCell("A3", "Debt", 1), textCell("B3", "Starting balance", 1), textCell("C3", "Planned payment", 1), textCell("D3", "Actual payment", 1), textCell("E3", "Remaining balance", 1))
        listOf("Debt 1", "Debt 2", "Debt 3", "Debt 4", "Debt 5").forEachIndexed { index, label ->
            val r = index + 4
            debtRows += row(r, textCell("A$r", label), numberCell("B$r", 0), numberCell("C$r", 0), numberCell("D$r", 0), formulaCell("E$r", "MAX(B$r-D$r,0)"))
        }
        val review = sheet(
            row(1, textCell("A1", "MONTH-END REVIEW", 3)),
            row(3, textCell("A3", "Review prompt", 1), textCell("B3", "Your notes", 1)),
            row(4, textCell("A4", "What income did I receive?"), textCell("B4", "Enter notes here")),
            row(5, textCell("A5", "Which categories went over plan?"), textCell("B5", "Enter notes here")),
            row(6, textCell("A6", "What spending can I adjust next month?"), textCell("B6", "Enter notes here")),
            row(7, textCell("A7", "How much did I add to savings?"), textCell("B7", "Enter notes here")),
            row(8, textCell("A8", "What payments need attention?"), textCell("B8", "Enter notes here")),
            row(9, textCell("A9", "One change for next month"), textCell("B9", "Enter notes here"))
        )
        val startHere = sheet(
            row(1, textCell("A1", "START HERE • YOUR MONTHLY MONEY RESET", 3)),
            row(3, textCell("A3", "Step", 1), textCell("B3", "What to do", 1)),
            row(4, textCell("A4", "1"), textCell("B4", "Open Monthly Budget and replace every sample amount with your own figures.")),
            row(5, textCell("A5", "2"), textCell("B5", "Enter planned amounts before the month begins, then update Actual as money comes in or goes out.")),
            row(6, textCell("A6", "3"), textCell("B6", "Check the Dashboard for income, expenses, remaining money and visual comparisons.")),
            row(7, textCell("A7", "4"), textCell("B7", "Add your savings targets and current balances in Savings Goals.")),
            row(8, textCell("A8", "5"), textCell("B8", "Track debt payments in Debt Tracker; enter actual payments to update remaining balances.")),
            row(9, textCell("A9", "6"), textCell("B9", "Use Monthly Review at month-end to record lessons and one improvement for next month.")),
            row(11, textCell("A11", "IMPORTANT", 1)),
            row(12, textCell("A12", "This workbook is an educational planning tool, not financial, tax or debt advice.")),
            row(13, textCell("A13", "Sample amounts are examples only. Replace them before relying on the calculations."))
        )
        val budgetSheet = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" zoomScale="90"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="4" width="18" customWidth="1"/></cols><sheetFormatPr defaultRowHeight="22"/><sheetData>${budgetRows.joinToString("")}</sheetData><autoFilter ref="A3:D10"/></worksheet>"""
        val budgetSheetWithVarianceBars = budgetSheet.replace(
            """<autoFilter ref="A3:D10"/>""",
            """<autoFilter ref="A3:D10"/><conditionalFormatting sqref="D4:D10"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF70AD47"/></dataBar></cfRule></conditionalFormatting>"""
        )
        val savingsSheet = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" zoomScale="90"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="4" width="18" customWidth="1"/></cols><sheetFormatPr defaultRowHeight="22"/><sheetData>${savingsRows.joinToString("")}</sheetData><autoFilter ref="A3:D8"/></worksheet>"""
        val debtSheet = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" zoomScale="90"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="24" customWidth="1"/><col min="2" max="5" width="19" customWidth="1"/></cols><sheetFormatPr defaultRowHeight="22"/><sheetData>${debtRows.joinToString("")}</sheetData><autoFilter ref="A3:E8"/></worksheet>"""
        return linkedMapOf(
            "[Content_Types].xml" to """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${(1..6).joinToString("") { """<Override PartName="/xl/worksheets/sheet$it.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>""" }}</Types>""",
            "_rels/.rels" to """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>""",
            "xl/workbook.xml" to """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Dashboard" sheetId="1" r:id="rId1"/><sheet name="Monthly Budget" sheetId="2" r:id="rId2"/><sheet name="Savings Goals" sheetId="3" r:id="rId3"/><sheet name="Debt Tracker" sheetId="4" r:id="rId4"/><sheet name="Monthly Review" sheetId="5" r:id="rId5"/><sheet name="Start Here" sheetId="6" r:id="rId6"/></sheets><calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>""",
            "xl/_rels/workbook.xml.rels" to """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${(1..6).joinToString("") { """<Relationship Id="rId$it" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet$it.xml"/>""" }}<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>""",
            "xl/styles.xml" to """<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Aptos"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Aptos"/></font><font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Aptos Display"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF193B63"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"><alignment horizontal="right" vertical="center"/></xf><xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="left" vertical="center"/></xf></cellXfs></styleSheet>""",
            "xl/worksheets/sheet1.xml" to dashboardWithDataBars,
            "xl/worksheets/sheet2.xml" to budgetSheetWithVarianceBars,
            "xl/worksheets/sheet3.xml" to savingsSheet,
            "xl/worksheets/sheet4.xml" to debtSheet,
            "xl/worksheets/sheet5.xml" to review,
            "xl/worksheets/sheet6.xml" to startHere
        )
    }

    fun createXlsx(): ByteArray {
        val parts = entries()
        validateParts(parts)
        val output = ByteArrayOutputStream()
        ZipOutputStream(output).use { zip ->
            parts.forEach { (name, content) ->
                zip.putNextEntry(ZipEntry(name))
                zip.write(content.toByteArray(Charsets.UTF_8))
                zip.closeEntry()
            }
        }
        return output.toByteArray()
    }

    internal fun validateParts(parts: Map<String, String>) {
        val required = listOf("[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml") +
            (1..6).map { "xl/worksheets/sheet$it.xml" }
        require(required.all { parts.containsKey(it) }) { "Budget workbook package is missing required Office Open XML parts." }
        val workbook = parts.getValue("xl/workbook.xml")
        val sheetNames = listOf("Dashboard", "Monthly Budget", "Savings Goals", "Debt Tracker", "Monthly Review", "Start Here")
        require(sheetNames.all { """name="$it"""" in workbook }) {
            "Budget workbook is missing a required worksheet."
        }
        val relationships = parts.getValue("xl/_rels/workbook.xml.rels")
        require((1..6).all { """Id="rId$it"""" in relationships && """Target="worksheets/sheet$it.xml"""" in relationships }) {
            "Budget workbook worksheet relationships are incomplete."
        }
        require("""Id="rId7"""" in relationships && """Target="styles.xml"""" in relationships) {
            "Budget workbook styles relationship is missing."
        }
        val formulas = parts.filterKeys { it.startsWith("xl/worksheets/") }.values.joinToString("")
        require("<f>" in formulas && "SUM(" in formulas && "MAX(" in formulas &&
            "Monthly Budget" in formulas && "Savings Goals" in formulas && "#REF!" !in formulas) {
            "Budget workbook formula integrity checks failed."
        }
    }
}
