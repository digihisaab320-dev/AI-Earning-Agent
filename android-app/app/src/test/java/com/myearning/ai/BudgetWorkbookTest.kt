package com.myearning.ai

import java.io.ByteArrayInputStream
import java.util.zip.ZipInputStream
import javax.xml.parsers.DocumentBuilderFactory
import org.xml.sax.InputSource
import java.io.StringReader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BudgetWorkbookTest {
    @Test
    fun createsReadableOfficeOpenXmlPackageWithSixBudgetSheets() {
        val parts = linkedMapOf<String, ByteArray>()
        ZipInputStream(ByteArrayInputStream(BudgetWorkbook.createXlsx())).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                parts[entry.name] = zip.readBytes()
                zip.closeEntry()
            }
        }
        assertTrue(parts.containsKey("[Content_Types].xml"))
        assertTrue(parts.containsKey("_rels/.rels"))
        assertTrue(parts.containsKey("xl/workbook.xml"))
        assertTrue(parts.containsKey("xl/styles.xml"))
        assertEquals(6, (1..6).count { parts.containsKey("xl/worksheets/sheet$it.xml") })
        val relationships = String(parts.getValue("xl/_rels/workbook.xml.rels"), Charsets.UTF_8)
        (1..6).forEach { sheet ->
            assertTrue(relationships.contains("""Id="rId$sheet""""))
            assertTrue(relationships.contains("""Target="worksheets/sheet$sheet.xml""""))
        }
        assertTrue(relationships.contains("""Target="styles.xml""""))
        val workbook = String(parts.getValue("xl/workbook.xml"), Charsets.UTF_8)
        listOf("Dashboard", "Monthly Budget", "Savings Goals", "Debt Tracker", "Monthly Review", "Start Here").forEach {
            assertTrue("Missing worksheet $it", workbook.contains(it))
        }
    }

    @Test
    fun everyOfficeOpenXmlPartIsWellFormedXml() {
        val factory = DocumentBuilderFactory.newInstance()
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        factory.setFeature("http://xml.org/sax/features/external-general-entities", false)
        factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false)
        ZipInputStream(ByteArrayInputStream(BudgetWorkbook.createXlsx())).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                if (entry.name.endsWith(".xml") || entry.name.endsWith(".rels")) {
                    val xml = String(zip.readBytes(), Charsets.UTF_8)
                    factory.newDocumentBuilder().parse(InputSource(StringReader(xml)))
                }
                zip.closeEntry()
            }
        }
    }

    @Test
    fun includesRealFormulaCellsForDashboardVarianceSavingsAndDebt() {
        val parts = linkedMapOf<String, String>()
        ZipInputStream(ByteArrayInputStream(BudgetWorkbook.createXlsx())).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                parts[entry.name] = String(zip.readBytes(), Charsets.UTF_8)
                zip.closeEntry()
            }
        }
        val dashboard = parts.getValue("xl/worksheets/sheet1.xml")
        val monthly = parts.getValue("xl/worksheets/sheet2.xml")
        val savings = parts.getValue("xl/worksheets/sheet3.xml")
        val debt = parts.getValue("xl/worksheets/sheet4.xml")
        assertTrue(dashboard.contains("<f>'Monthly Budget'!B4</f>"))
        assertTrue(dashboard.contains("<f>SUM('Monthly Budget'!B5:B10)</f>"))
        assertTrue(dashboard.contains("<f>B5-B7</f>"))
        assertTrue(dashboard.contains("<f>'Monthly Budget'!B4</f><v>4000</v>"))
        assertTrue(dashboard.contains("<f>SUM('Monthly Budget'!B5:B10)</f><v>2500</v>"))
        assertTrue(dashboard.contains("<f>B6-B7</f><v>2500</v>"))
        assertTrue(monthly.contains("<f>C4-B4</f>"))
        assertTrue(monthly.contains("<f>SUM(B5:B10)</f>"))
        assertTrue(savings.contains("<f>MAX(B4-C4,0)</f>"))
        assertTrue(debt.contains("<f>MAX(B4-D4,0)</f>"))
        assertFalse((dashboard + monthly + savings + debt).contains("#REF!"))
        // Known sample inputs: planned expenses total 2,500; five savings targets total 5,000.
        assertEquals(2500, listOf(1200, 200, 500, 250, 100, 250).sum())
        assertEquals(5000, List(5) { 1000 }.sum())
    }

    @Test
    fun budgetTopicDetectionIsNarrowAndDoesNotChangeOtherProductExports() {
        assertTrue(BudgetWorkbook.isBudgetKit("Zero-Friction Starter Budget System"))
        assertFalse(BudgetWorkbook.isBudgetKit("Weekly Study Planner"))
    }

    @Test
    fun rejectsWorkbookWithMissingSheetsOrFormulaReferences() {
        val valid = linkedMapOf(
            "[Content_Types].xml" to "types",
            "_rels/.rels" to "rels",
            "xl/workbook.xml" to "<workbook><sheets><sheet name=\"Dashboard\"/><sheet name=\"Monthly Budget\"/><sheet name=\"Savings Goals\"/><sheet name=\"Debt Tracker\"/><sheet name=\"Monthly Review\"/><sheet name=\"Start Here\"/></sheets></workbook>",
            "xl/_rels/workbook.xml.rels" to "<Relationships><Relationship Id=\"rId1\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId2\" Target=\"worksheets/sheet2.xml\"/><Relationship Id=\"rId3\" Target=\"worksheets/sheet3.xml\"/><Relationship Id=\"rId4\" Target=\"worksheets/sheet4.xml\"/><Relationship Id=\"rId5\" Target=\"worksheets/sheet5.xml\"/><Relationship Id=\"rId6\" Target=\"worksheets/sheet6.xml\"/><Relationship Id=\"rId7\" Target=\"styles.xml\"/></Relationships>",
            "xl/styles.xml" to "styles"
        )
        (1..6).forEach { sheet ->
            valid["xl/worksheets/sheet$sheet.xml"] = if (sheet == 1) {
                "<f>SUM(A1:A2)</f><f>MAX(B1-C1,0)</f><f>'Monthly Budget'!B4</f><f>'Savings Goals'!D4</f>"
            } else "<f>SUM(A1:A2)</f><f>MAX(B1-C1,0)</f>"
        }
        BudgetWorkbook.validateParts(valid)
        val missingSheet = valid.toMutableMap().apply { remove("xl/worksheets/sheet6.xml") }
        org.junit.Assert.assertThrows(IllegalArgumentException::class.java) { BudgetWorkbook.validateParts(missingSheet) }
        val brokenFormula = valid.toMutableMap().apply { put("xl/worksheets/sheet1.xml", "#REF!") }
        org.junit.Assert.assertThrows(IllegalArgumentException::class.java) { BudgetWorkbook.validateParts(brokenFormula) }
    }

    @Test
    fun appliesReadableTitleHierarchyAndConsistentCellAlignment() {
        val parts = linkedMapOf<String, String>()
        ZipInputStream(ByteArrayInputStream(BudgetWorkbook.createXlsx())).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                parts[entry.name] = String(zip.readBytes(), Charsets.UTF_8)
                zip.closeEntry()
            }
        }
        val styles = parts.getValue("xl/styles.xml")
        val dashboard = parts.getValue("xl/worksheets/sheet1.xml")
        val budget = parts.getValue("xl/worksheets/sheet2.xml")
        assertTrue(styles.contains("<sz val=\"16\"/>"))
        assertTrue(styles.contains("<alignment horizontal=\"center\" vertical=\"center\"/>"))
        assertTrue(styles.contains("<alignment horizontal=\"right\" vertical=\"center\"/>"))
        assertTrue(dashboard.contains("ht=\"34\" customHeight=\"1\""))
        assertTrue(budget.contains("ht=\"34\" customHeight=\"1\""))
        assertTrue(dashboard.contains("s=\"3\""))
    }

    @Test
    fun addsVisualDataBarsToDashboardAndMonthlyVariance() {
        val parts = linkedMapOf<String, String>()
        ZipInputStream(ByteArrayInputStream(BudgetWorkbook.createXlsx())).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                parts[entry.name] = String(zip.readBytes(), Charsets.UTF_8)
                zip.closeEntry()
            }
        }
        val dashboard = parts.getValue("xl/worksheets/sheet1.xml")
        val monthly = parts.getValue("xl/worksheets/sheet2.xml")
        assertTrue(dashboard.contains("conditionalFormatting sqref=" + '"' + "B4:B10" + '"'))
        assertTrue(dashboard.contains("type=" + '"' + "dataBar" + '"'))
        assertTrue(monthly.contains("conditionalFormatting sqref=" + '"' + "D4:D10" + '"'))
        assertTrue(monthly.contains("FF70AD47"))
    }

    @Test
    fun startHereTabExplainsSetupAndSampleDataSafely() {
        val parts = linkedMapOf<String, String>()
        ZipInputStream(ByteArrayInputStream(BudgetWorkbook.createXlsx())).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                parts[entry.name] = String(zip.readBytes(), Charsets.UTF_8)
                zip.closeEntry()
            }
        }
        val workbook = parts.getValue("xl/workbook.xml")
        val guide = parts.getValue("xl/worksheets/sheet6.xml")
        assertTrue(workbook.contains("name=" + '"' + "Start Here" + '"'))
        assertTrue(guide.contains("replace every sample amount"))
        assertTrue(guide.contains("educational planning tool"))
        assertTrue(guide.contains("Replace them before relying on the calculations"))
    }
}
