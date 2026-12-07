/**
 * Backfill the campaign activity log lines that track a creator's way to an invoice:
 *
 *   1. "<Admin> approved <Creator>'s submission Posting Link"  (V4 only — V3 already logged it)
 *   2. "<Creator> submitted N receipts" / "<Creator> resubmitted receipt RB-…"
 *   3. "Invoice INV-xxxx for <Creator> was generated"  (performed by System)
 *
 * Times come from the records themselves:
 *   - posting link approval → the approval Feedback row approvePostingLinkV4 writes
 *   - receipts → CreatorAgreement.receiptsSubmittedAt, ReimbursementReceipt.submittedAt
 *   - invoice → Invoice.createdAt
 *
 * Dry run by default. Pass --apply to write.
 *
 *   npx tsx src/scripts/backfillInvoiceTrailLogs.ts
 *   npx tsx src/scripts/backfillInvoiceTrailLogs.ts --apply
 *
 * Safe to run more than once: every line it writes carries metadata.event + an id, and a line
 * is skipped when the log already has one for that id (or a matching message for invoices).
 */
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');

type LogRow = Prisma.CampaignLogCreateManyInput;
interface ExistingLog {
  message: string;
  metadata: Prisma.JsonValue;
}

const meta = (log: ExistingLog) => (log.metadata ?? {}) as Record<string, unknown>;
const agreementLabel = (round: number) => (round > 1 ? ` (Agreement ${round})` : '');
const receiptReference = (agreementId: string, order: number) => `RB-${agreementId.slice(-4).toUpperCase()}-${order}`;

const loadLogs = async (campaignIds: string[]) => {
  const logs = await prisma.campaignLog.findMany({
    where: { campaignId: { in: campaignIds } },
    select: { campaignId: true, message: true, metadata: true },
  });

  const byCampaign = new Map<string, ExistingLog[]>();
  logs.forEach((log) => {
    if (!byCampaign.has(log.campaignId)) byCampaign.set(log.campaignId, []);
    byCampaign.get(log.campaignId)!.push(log);
  });
  return byCampaign;
};

const invoiceRows = async (logs: Map<string, ExistingLog[]>) => {
  const invoices = await prisma.invoice.findMany({
    select: {
      id: true,
      invoiceNumber: true,
      createdAt: true,
      campaignId: true,
      creatorId: true,
      round: true,
      invoiceType: true,
      parentInvoiceId: true,
      creator: { select: { user: { select: { name: true } } } },
    },
  });
  const numberById = new Map(invoices.map((invoice) => [invoice.id, invoice.invoiceNumber]));

  const rows: LogRow[] = [];
  invoices.forEach((invoice) => {
    const escaped = invoice.invoiceNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const numberPattern = new RegExp(`\\b${escaped}\\b.*was generated`, 'i');
    const alreadyLogged = (logs.get(invoice.campaignId) ?? []).some(
      (log) => meta(log).invoiceId === invoice.id || numberPattern.test(log.message),
    );
    if (alreadyLogged) return;

    const name = invoice.creator.user?.name || 'Unknown Creator';
    const isReimbursement = invoice.invoiceType === 'REIMBURSEMENT';
    const parentNumber = invoice.parentInvoiceId ? numberById.get(invoice.parentInvoiceId) : undefined;

    rows.push({
      campaignId: invoice.campaignId,
      createdAt: invoice.createdAt,
      adminId: null,
      message: isReimbursement
        ? `Reimbursement invoice ${invoice.invoiceNumber} for ${name} was generated${parentNumber ? ` (related to ${parentNumber})` : ''}`
        : `Invoice ${invoice.invoiceNumber} for ${name} was generated`,
      metadata: {
        event: 'invoice_generated',
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        creatorId: invoice.creatorId,
        round: invoice.round,
        ...(isReimbursement && { invoiceType: 'REIMBURSEMENT' }),
        backfilled: true,
      },
    });
  });

  const pairs = new Map(
    invoices.map((invoice) => [
      `${invoice.campaignId}|${invoice.creatorId}`,
      { campaignId: invoice.campaignId, userId: invoice.creatorId },
    ]),
  );

  return { rows, pairs: [...pairs.values()] };
};

const postingLinkRows = async (pairs: { campaignId: string; userId: string }[], logs: Map<string, ExistingLog[]>) => {
  const submissions = await prisma.submission.findMany({
    where: {
      OR: pairs,
      submissionVersion: 'v4',
      status: 'POSTED',
      content: { not: null },
    },
    select: {
      id: true,
      campaignId: true,
      userId: true,
      user: { select: { name: true } },
      // approvePostingLinkV4's approval: COMMENT, not sent to creator, empty, tied to no video or comment
      feedback: {
        where: { type: 'COMMENT', sentToCreator: false, videoId: null, submissionCommentId: null },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { createdAt: true, adminId: true, content: true, admin: { select: { name: true } } },
      },
    },
  });

  const rows: LogRow[] = [];
  let noEvidence = 0;

  submissions.forEach((submission) => {
    const alreadyLogged = (logs.get(submission.campaignId) ?? []).some(
      (log) => meta(log).event === 'posting_link_approved' && meta(log).submissionId === submission.id,
    );
    if (alreadyLogged) return;

    const approval = submission.feedback[0];
    if (!approval || approval.content) {
      noEvidence += 1;
      return;
    }

    rows.push({
      campaignId: submission.campaignId,
      createdAt: approval.createdAt,
      adminId: approval.adminId,
      message: `${approval.admin.name || 'Admin'} approved ${submission.user.name || 'Creator'}'s submission Posting Link`,
      metadata: {
        event: 'posting_link_approved',
        submissionId: submission.id,
        creatorId: submission.userId,
        backfilled: true,
      },
    });
  });

  return { rows, noEvidence };
};

const receiptRows = async (logs: Map<string, ExistingLog[]>) => {
  const agreements = await prisma.creatorAgreement.findMany({
    where: { receiptsSubmittedAt: { not: null } },
    select: {
      id: true,
      campaignId: true,
      userId: true,
      round: true,
      receiptsSubmittedAt: true,
      user: { select: { name: true } },
      reimbursementReceipts: {
        where: { submittedAt: { not: null } },
        select: { id: true, order: true, submittedAt: true },
      },
    },
  });

  const rows: LogRow[] = [];

  agreements.forEach((agreement) => {
    const campaignLogs = logs.get(agreement.campaignId) ?? [];
    const name = agreement.user?.name || 'Creator';
    const submittedAt = agreement.receiptsSubmittedAt!;

    // A replaced receipt gets a fresh submittedAt; the rest keep the batch time
    const resubmitted = agreement.reimbursementReceipts.filter(
      (receipt) => receipt.submittedAt!.getTime() - submittedAt.getTime() > 60_000,
    );
    const count = agreement.reimbursementReceipts.length;

    const batchLogged = campaignLogs.some(
      (log) => meta(log).event === 'receipts_submitted' && meta(log).agreementId === agreement.id,
    );
    if (!batchLogged && count) {
      rows.push({
        campaignId: agreement.campaignId,
        createdAt: submittedAt,
        adminId: agreement.userId,
        message: `${name} submitted ${count} receipt${count > 1 ? 's' : ''}${agreementLabel(agreement.round)}`,
        metadata: {
          event: 'receipts_submitted',
          agreementId: agreement.id,
          creatorId: agreement.userId,
          round: agreement.round,
          count,
          backfilled: true,
        },
      });
    }

    resubmitted.forEach((receipt) => {
      const logged = campaignLogs.some(
        (log) => meta(log).event === 'receipt_resubmitted' && meta(log).receiptId === receipt.id,
      );
      if (logged) return;

      rows.push({
        campaignId: agreement.campaignId,
        createdAt: receipt.submittedAt!,
        adminId: agreement.userId,
        message: `${name} resubmitted receipt ${receiptReference(agreement.id, receipt.order)}${agreementLabel(agreement.round)}`,
        metadata: {
          event: 'receipt_resubmitted',
          agreementId: agreement.id,
          receiptId: receipt.id,
          creatorId: agreement.userId,
          round: agreement.round,
          backfilled: true,
        },
      });
    });
  });

  return rows;
};

const run = async () => {
  const campaignIds = (
    await prisma.campaign.findMany({
      where: {
        OR: [{ invoice: { some: {} } }, { creatorAgreement: { some: { receiptsSubmittedAt: { not: null } } } }],
      },
      select: { id: true },
    })
  ).map((campaign) => campaign.id);

  const logs = await loadLogs(campaignIds);

  const invoices = await invoiceRows(logs);
  const postings = await postingLinkRows(invoices.pairs, logs);
  const receipts = await receiptRows(logs);

  const rows = [...postings.rows, ...receipts, ...invoices.rows];

  console.log(`Campaigns checked: ${campaignIds.length}`);
  console.log(
    `Posting link approvals to add: ${postings.rows.length} (no approval record found: ${postings.noEvidence})`,
  );
  console.log(`Receipt submissions to add: ${receipts.length}`);
  console.log(`Invoice generated lines to add: ${invoices.rows.length}`);
  rows.slice(0, 15).forEach((row) => console.log(`  ${(row.createdAt as Date).toISOString()}  ${row.message}`));

  if (!APPLY) {
    console.log('\nDry run. Re-run with --apply to write these lines.');
    return;
  }

  const { count } = await prisma.campaignLog.createMany({ data: rows });
  console.log(`\nWrote ${count} campaign log line(s).`);
};

run()
  .finally(async () => {
    await prisma.$disconnect();
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
