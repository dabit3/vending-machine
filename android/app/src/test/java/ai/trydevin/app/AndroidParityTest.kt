package ai.trydevin.app

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlinx.serialization.json.Json

class AndroidParityTest {
    @Test
    fun giveawayExportListsEachCouponOnceAndLeavesNewEntriesUnclaimed() {
        val row = Json.parseToJsonElement(
            """{"email":"winner@example.com","name":"Jo","entryCount":3,"claimed":true,"claimedCodes":["A","B"]}""",
        )
        assertEquals(
            listOf(
                listOf("winner@example.com", "Jo", "true", "A"),
                listOf("winner@example.com", "Jo", "true", "B"),
                listOf("winner@example.com", "Jo", "false", ""),
            ),
            attendeeExportRows(row),
        )
        val allBlocks = Json.parseToJsonElement("""{"email":"@winner","claimed":true,"claimedCodes":["A","B"]}""")
        assertEquals(listOf(listOf("@winner", "", "true", "A B")), attendeeExportRows(allBlocks))
        val relisted = Json.parseToJsonElement("""{"email":"@winner","entryCount":2,"claimedCodes":["A","B","C"]}""")
        assertEquals(listOf("A", "B C"), attendeeExportRows(relisted).map { it.last() })
    }

    @Test
    fun listGiveawaysKeepRepeatedParticipantsButNotDuplicateColumnsOrCodes() {
        val pasted = List(10) { "@winner" }.joinToString("\n")
        assertEquals(10, splitAddresses(pasted, keepDuplicates = true).size)
        assertEquals(1, splitAddresses(pasted).size)
        val emails = List(10) { listOf("winner@example.com", "WINNER@example.com") }
        assertEquals(10, extractImport(emails, false, false, keepDuplicates = true).size)
        assertEquals(1, extractImport(emails, false, false).size)
        val handles = listOf(listOf("handle"), listOf("@winner"), listOf("x.com/Winner"))
        assertEquals(listOf("@winner", "@winner"), extractImport(handles, true, false, keepDuplicates = true))
        assertEquals(listOf("@winner"), extractImport(handles, true, false))
        assertEquals(listOf("A"), extractImport(List(2) { listOf("A") }, false, true, keepDuplicates = true))
    }

    @Test
    fun designPaletteKeepsTextLegibleInBothThemes() {
        fun contrast(first: Color, second: Color): Float {
            val values = listOf(first.luminance(), second.luminance()).sorted()
            return (values[1] + 0.05f) / (values[0] + 0.05f)
        }
        for (dark in listOf(false, true)) {
            val colors = tryDevinColors(dark)
            assertTrue(contrast(colors.onPrimary, colors.primary) >= 4.5f)
            assertTrue(contrast(colors.onSurfaceVariant, colors.surface) >= 4.5f)
            assertTrue(contrast(colors.onSurfaceVariant, colors.surfaceContainer) >= 4.5f)
            assertTrue(contrast(colors.onSurface, colors.surfaceContainerHigh) >= 4.5f)
            assertTrue(contrast(colors.onSurfaceVariant, colors.surfaceVariant) >= 4.5f)
            assertTrue(contrast(colors.onPrimaryContainer, colors.primaryContainer) >= 4.5f)
            assertTrue(contrast(colors.tertiary, colors.background) >= 4.5f)
            assertTrue(contrast(colors.tertiary, colors.surface) >= 4.5f)
        }
    }

    @Test
    fun soldOutPreviewUsesConfiguredBlocksOrAnUnnamedFallback() {
        val options = Json.parseToJsonElement("""[{"codeType":"Pro"},{"codeType":"Max"}]""").items()
        assertEquals(listOf("Pro", "Max"), previewBlockTypes(emptyList(), options))
        assertEquals(listOf("Pro", "Max"), previewBlockTypes(listOf("Pro"), options))
        assertEquals(listOf(""), previewBlockTypes(emptyList(), emptyList()))
    }

    @Test
    fun requiresExplicitUploadDestinationWhenAllCodesListsMultipleBlocks() {
        val types = listOf("Pro", "Max")
        assertNull(codeUploadType(types, null))
        assertNull(codeUploadType(types, "Retired"))
        assertEquals("Max", codeUploadType(types, "Max"))
        assertEquals("Pro", codeUploadType(listOf("Pro"), null))
        assertEquals("", codeUploadType(emptyList(), null))
    }

    @Test
    fun readsReceiptTermsFromTheConvexResponse() {
        assertEquals("Redeemable 2 times, each for 3 months", receiptTerms(Json.parseToJsonElement("""{"redemptions":2,"months":3}""")))
        assertEquals("Applies for 3 months", receiptTerms(Json.parseToJsonElement("""{"redemptions":1,"months":3}""")))
        assertNull(receiptTerms(null))
    }

    @Test
    fun rejectsNonAsciiStripePrefixBeforeUppercasing() {
        val draft = StripeDraft()
        val config = Json.parseToJsonElement("""{"configured":true}""")
        draft.fields["name"] = "Test batch"
        draft.fields["amount"] = "20"
        draft.fields["prefix"] = "ß"
        assertThrows(IllegalArgumentException::class.java) { draft.payload(config) }
        draft.fields["prefix"] = "ab"
        assertEquals("AB", draft.payload(config)["codePrefix"])
    }

    @Test
    fun importsXProfileUrlsWithTrailingSlashFromHandleColumn() {
        val rows = listOf(listOf("X handle"), listOf("https://x.com/Example/?s=20"))
        assertEquals(listOf("@example"), extractImport(rows, xHandles = true, codes = false))
    }

    @Test
    fun selectsPromoCodeWorksheetBeforeFallingBackToFirstTab() {
        val overview = "Overview" to "sheet1.xml"
        val codes = "Promo Code" to "sheet2.xml"
        assertEquals(listOf(codes), selectCodeWorksheets(listOf(overview, codes)))
        assertEquals(listOf(overview), selectCodeWorksheets(listOf(overview)))
    }

    @Test
    fun prefersCodesOverCodeInstructionsTab() {
        val instructions = "Code Instructions" to "sheet1.xml"
        val codes = "Codes" to "sheet2.xml"
        assertEquals(listOf(codes), selectCodeWorksheets(listOf(instructions, codes)))
    }

    @Test
    fun gatesChoicesButCombinesFirstClaimAndInstructionsWithoutAChoice() {
        val instructions = "Enter the code at checkout."
        assertEquals(ClaimInstructionAction.ReadBeforeChoosing, claimInstructionAction(instructions, read = false, mustChoose = true))
        assertEquals(ClaimInstructionAction.DispenseAndRead, claimInstructionAction(instructions, read = false, mustChoose = false))
        assertEquals(ClaimInstructionAction.Dispense, claimInstructionAction(instructions, read = true, mustChoose = true))
        assertEquals(ClaimInstructionAction.Dispense, claimInstructionAction("", read = false, mustChoose = false))
    }

    @Test
    fun routesWebClaimsAndAdminLinks() {
        assertEquals(Route(Screen.Event, "demo-day"), tryDevinRoute("https://trydevin.ai/demo-day"))
        assertEquals(Route(Screen.EventQr, "demo-day"), tryDevinRoute("https://trydevin.ai/demo-day/qr"))
        assertEquals(Route(Screen.WalkUpClaim, "token"), tryDevinRoute("https://trydevin.ai/claim/token"))
        assertEquals(Route(Screen.Pickup, "token"), tryDevinRoute("https://trydevin.ai/pickup/token"))
        assertEquals(Route(Screen.WalkUpAdmin, "id:abc"), tryDevinRoute("https://trydevin.ai/admin/events/abc/walkup"))
        assertEquals(Route(Screen.NewBatch), tryDevinRoute("https://trydevin.ai/admin/codes/new"))
    }

    @Test
    fun rejectsForeignLinksAndUnsafeMarkdownUrls() {
        assertNull(tryDevinRoute("https://trydevin.ai.example.org/demo-day"))
        assertNull(tryDevinRoute("http://trydevin.ai/demo-day"))
        assertNull(safeLink("javascript:alert(1)"))
        assertEquals("https://trydevin.ai", safeLink("https://trydevin.ai"))
    }

    @Test
    fun importsQuotedCsvAndNeutralizesExportedFormulas() {
        val rows = csvRows("name,email\r\n\"Doe, Jane\",Jane@example.org")
        assertEquals(listOf("Doe, Jane", "Jane@example.org"), rows.last())
        assertEquals(listOf("jane@example.org"), extractImport(rows, xHandles = false, codes = false))
        assertEquals("\"'=1+1\"", csvText(listOf(listOf("=1+1"))))
    }
}
