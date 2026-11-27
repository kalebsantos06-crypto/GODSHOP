import React, { useRef } from 'react';
import { formatBRL } from '../lib/formatCurrency';
import { formatLongDatePtBR, formatShortDatePtBR, getPromissoryCentralParts } from '../lib/promissoryNote';
import { downloadPromissoryElementAsPDF, printPromissoryElement } from '../lib/promissoryPdf';
import SignatureDisplay from './SignatureDisplay';
import { Download, Printer, ShieldCheck, CheckCircle2, AlertTriangle, Clock, FileText } from 'lucide-react';
import type { DocumentFormalizationRecord, PromissoryBundle, PromissoryNoteItem } from '../types';

interface SinglePromissoryCardProps {
  note: PromissoryNoteItem;
  logoImage?: string | null;
  signatureData?: string | null;
  signerName?: string | null;
  signedAt?: string | null;
  signedIp?: string | null;
  integrityStatus: 'unsigned' | 'legacy_signed' | 'formalized_valid' | 'modified_after_signature';
  formalization?: DocumentFormalizationRecord | null;
  bundleHash?: string;
  showIndividualActions?: boolean;
}

export function SinglePromissoryCard({
  note,
  logoImage,
  signatureData,
  signerName,
  signedAt,
  signedIp,
  integrityStatus,
  formalization,
  bundleHash,
  showIndividualActions = true,
}: SinglePromissoryCardProps) {
  const cardWrapperRef = useRef<HTMLDivElement>(null);

  const canDisplaySignature =
    Boolean(signatureData) &&
    (integrityStatus === 'formalized_valid' || integrityStatus === 'legacy_signed');

  const isModified = integrityStatus === 'modified_after_signature';

  const handleDownloadOne = async () => {
    if (!cardWrapperRef.current) return;
    const cleanClient = (note.debtor.name || 'Cliente').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 20);
    const suffix = note.isSingleNote ? 'Unica' : `Parcela_${String(note.installmentIndex).padStart(2, '0')}`;
    await downloadPromissoryElementAsPDF(
      cardWrapperRef.current,
      `Nota_Promissoria_${cleanClient}_${suffix}.pdf`,
      `Nota Promissória ${note.noteNumber} - GODSHOP`
    );
  };

  const handlePrintOne = () => {
    if (!cardWrapperRef.current) return;
    printPromissoryElement(cardWrapperRef.current, `Nota Promissória ${note.noteNumber} - GODSHOP`);
  };

  return (
    <div className="space-y-2">
      {showIndividualActions && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 print:hidden">
          <div className="text-xs text-slate-600 font-medium flex items-center gap-2">
            <FileText className="h-3.5 w-3.5 text-[#D4AF37]" />
            <span>
              {note.isSingleNote
                ? 'Nota Promissória Única (Saldo Total)'
                : `Nota Promissória — Parcela ${String(note.installmentIndex).padStart(2, '0')} de ${String(note.saleSummary.installmentsCount).padStart(2, '0')}`}
            </span>
            <span className="text-slate-400">·</span>
            <span className="font-mono text-slate-500">{note.id}</span>
            {note.isPaid && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-black uppercase">
                <CheckCircle2 className="h-3 w-3" /> Quitada e Paga
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadOne}
              className="px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#D4AF37]" />
              PDF desta Nota
            </button>
            <button
              type="button"
              onClick={handlePrintOne}
              className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Printer className="h-3.5 w-3.5" />
              Imprimir
            </button>
          </div>
        </div>
      )}

      <div ref={cardWrapperRef}>
        <div
          data-promissory-card="true"
          className="bg-white text-slate-900 border-2 border-slate-900 rounded-xl p-6 sm:p-8 shadow-sm space-y-5 relative overflow-hidden"
        >
          {/* Top Formal Title Header */}
          <div className="border-b-2 border-[#D4AF37] pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              {logoImage ? (
                <img
                  src={logoImage}
                  alt="GODSHOP"
                  className="h-14 w-14 object-contain rounded-lg border border-slate-200 p-1 bg-white"
                />
              ) : (
                <div className="h-14 w-14 rounded-lg border-2 border-[#D4AF37] bg-slate-900 text-[#D4AF37] flex items-center justify-center font-black text-sm tracking-wider">
                  GS
                </div>
              )}
              <div>
                <p className="text-[10px] font-black uppercase tracking-[0.25em] text-[#B8860B]">
                  {note.creditor.name || 'GODSHOP'} — Título de Crédito Comercial
                </p>
                <h2 className="text-xl sm:text-2xl font-black uppercase tracking-[0.14em] text-slate-900 leading-tight">
                  Nota Promissória
                </h2>
                <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                  Vinculada ao Termo de Garantia <span className="font-mono font-bold text-slate-800">{note.warrantyTermId}</span>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:text-right gap-x-6 gap-y-2 border-t sm:border-t-0 pt-3 sm:pt-0 border-slate-100">
              <div>
                <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block">Documento Nº</span>
                <span className="text-xs font-black font-mono text-slate-900">{note.noteNumber}</span>
              </div>
              <div>
                <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block">
                  {note.isSingleNote ? 'Modalidade' : 'Parcela'}
                </span>
                <span className="text-xs font-black text-slate-900">
                  {note.isSingleNote
                    ? 'Nota Única'
                    : `${String(note.installmentIndex).padStart(2, '0')} / ${String(note.saleSummary.installmentsCount).padStart(2, '0')}`}
                </span>
              </div>
              <div>
                <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block">Emissão</span>
                <span className="text-xs font-bold text-slate-800 tabular-nums">{formatShortDatePtBR(note.issueDate)}</span>
              </div>
              <div>
                <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block">Vencimento</span>
                <span className="text-xs font-black text-slate-900 tabular-nums">{formatShortDatePtBR(note.dueDate)}</span>
              </div>
            </div>
          </div>

          {/* Highlighted Amount + Formal Promissory Wording */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-stretch">
            <div className="sm:col-span-4 bg-slate-900 text-white rounded-xl p-4 flex flex-col justify-center border border-[#D4AF37]/40">
              <span className="text-[9px] font-black uppercase tracking-[0.2em] text-[#D4AF37]">
                Valor desta Nota
              </span>
              <span className="text-2xl font-black tracking-tight tabular-nums mt-1">
                {formatBRL(note.amount)}
              </span>
              <span className="text-[10px] text-slate-300 mt-1 leading-snug capitalize">
                ({note.amountExtenso})
              </span>
              {note.isPaid && (
                <span className="mt-2 inline-flex items-center gap-1 self-start px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-[9px] font-black uppercase tracking-wider">
                  <CheckCircle2 className="h-3 w-3" /> Quitada e Paga
                </span>
              )}
            </div>

            <div className="sm:col-span-8 bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs leading-relaxed text-slate-800 text-justify flex items-center">
              {(() => {
                const p = getPromissoryCentralParts(note);
                return (
                  <p>
                    Na data de vencimento indicada neste título (<strong>{p.shortDueDate}</strong>), pagarei à{' '}
                    <strong>{p.creditorName}</strong>
                    {p.creditorRepresentative ? ` (rep. ${p.creditorRepresentative})` : ''}
                    {p.creditorDocument ? `, inscrito(a) no CPF/CNPJ sob o nº ${p.creditorDocument}` : ''}, ou à sua ordem, a quantia{' '}
                    {p.isSingleNote ? 'total ' : ''}de <strong>{p.amountFormatted}</strong> (<strong>{p.amountExtenso}</strong>), em moeda corrente nacional,{' '}
                    {p.isSingleNote ? (
                      <>
                        referente à obrigação decorrente da compra identificada neste documento (<strong>Venda #{p.shortSaleCode}</strong>)
                      </>
                    ) : (
                      <>
                        referente à parcela <strong>{p.installmentLabel}</strong> da obrigação decorrente da compra identificada neste documento (<strong>Venda #{p.shortSaleCode}</strong>)
                      </>
                    )}
                    {p.plaza ? `, pagável na praça de ${p.plaza}` : ''}.
                  </p>
                );
              })()}
            </div>
          </div>

          {/* Debtor & Creditor Details */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            {/* Debtor (Emitente) */}
            <div className="border border-slate-200 rounded-xl p-4 space-y-2">
              <h4 className="text-[10px] font-black uppercase tracking-wider text-slate-500 border-b border-slate-100 pb-1.5">
                Emitente / Devedor (Comprador)
              </h4>
              <div className="space-y-1 text-slate-700">
                <p>
                  <span className="font-bold text-slate-900">Nome:</span> {note.debtor.name}
                </p>
                <p>
                  <span className="font-bold text-slate-900">CPF:</span> {note.debtor.cpf || 'Não informado'}
                </p>
                <p>
                  <span className="font-bold text-slate-900">Telefone/WhatsApp:</span> {note.debtor.phone || 'Não informado'}
                </p>
                <p>
                  <span className="font-bold text-slate-900">Endereço:</span>{' '}
                  {note.debtor.address || 'Não informado no cadastro'}
                </p>
              </div>
            </div>

            {/* Creditor (Beneficiário) */}
            <div className="border border-slate-200 rounded-xl p-4 space-y-2">
              <h4 className="text-[10px] font-black uppercase tracking-wider text-slate-500 border-b border-slate-100 pb-1.5">
                Beneficiário / Credor
              </h4>
              <div className="space-y-1 text-slate-700">
                <p>
                  <span className="font-bold text-slate-900">Credor:</span> {note.creditor.name}
                </p>
                {note.creditor.representative && (
                  <p>
                    <span className="font-bold text-slate-900">Representante:</span> {note.creditor.representative}
                  </p>
                )}
                {note.creditor.document && (
                  <p>
                    <span className="font-bold text-slate-900">CPF / CNPJ:</span> <span className="font-mono">{note.creditor.document}</span>
                  </p>
                )}
                {note.creditor.phone && (
                  <p>
                    <span className="font-bold text-slate-900">Telefone:</span> {note.creditor.phone}
                  </p>
                )}
                {(note.creditor.address || note.creditor.cityState) && (
                  <p>
                    <span className="font-bold text-slate-900">Endereço / Praça:</span>{' '}
                    {[note.creditor.address, note.creditor.cityState].filter(Boolean).join(' • ')}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Commercial Operation & Product Reference */}
          <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/70 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                Origem da Dívida — Venda e Equipamento Relacionado
              </span>
              <span className="font-mono text-[10px] text-slate-600">
                Venda #{note.saleId.split('-')[0].toUpperCase()} · Termo {note.warrantyTermId} · v{note.version}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Equipamento / Produto</span>
                <p className="font-bold text-slate-900">{note.productSummary.title}</p>
                {note.productSummary.items.some((i) => i.identifier) && (
                  <p className="text-[10px] font-mono text-slate-600 mt-0.5">
                    {note.productSummary.items
                      .filter((i) => i.identifier)
                      .map((i) => `${i.name}: ${i.identifier}`)
                      .join(' | ')}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <span className="text-[9px] font-bold uppercase text-slate-400 block">Valor Total da Compra</span>
                  <span className="font-bold text-slate-900 tabular-nums">{formatBRL(note.saleSummary.totalPrice)}</span>
                </div>
                <div>
                  <span className="text-[9px] font-bold uppercase text-slate-400 block">Valor de Entrada</span>
                  <span className="font-bold text-slate-900 tabular-nums">{formatBRL(note.saleSummary.downPayment)}</span>
                </div>
                <div>
                  <span className="text-[9px] font-bold uppercase text-slate-400 block">Saldo Devedor Parcelado</span>
                  <span className="font-black text-slate-900 tabular-nums">{formatBRL(note.saleSummary.financedBalance)}</span>
                </div>
                <div>
                  <span className="text-[9px] font-bold uppercase text-slate-400 block">Condição</span>
                  <span className="font-bold text-slate-800">
                    {note.saleSummary.installmentsCount}x ({note.saleSummary.installmentFrequency})
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Issuance Place & Signature Area */}
          <div className="pt-2 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <span>
                <strong>Local e Data de Emissão:</strong>{' '}
                {note.creditor.cityState ? `${note.creditor.cityState}, ` : ''}
                {formatLongDatePtBR(note.issueDate)}.
              </span>
              {note.isPaid && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-300 text-[10px] font-black uppercase tracking-wider text-emerald-800">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  {note.isSingleNote ? 'Nota Promissória Quitada e Paga' : 'Parcela Quitada e Paga'}
                  {typeof note.paidAmount === 'number' && note.paidAmount > 0 ? ` (${formatBRL(note.paidAmount)})` : ''}
                </span>
              )}
            </div>

            {isModified && (
              <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Condições alteradas após a assinatura anterior</p>
                  <p className="text-[11px] text-amber-800">
                    A assinatura da versão anterior não é aplicada automaticamente a valores ou vencimentos alterados. Emita a nova versão para nova formalização pelo cliente.
                  </p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-6 items-end pt-2">
              <div className="sm:col-span-8 flex flex-col items-center text-center">
                <div className="min-h-[76px] flex items-center justify-center w-full mb-1.5">
                  {canDisplaySignature ? (
                    <SignatureDisplay
                      signatureData={signatureData}
                      signerName={signerName || note.debtor.name}
                      alt="Assinatura Eletrônica do Emitente"
                      className="w-full max-w-[230px] h-auto object-contain"
                    />
                  ) : isModified ? (
                    <span className="text-[10px] text-amber-700 font-bold uppercase tracking-wider border border-amber-200 bg-amber-50 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5" /> Pendente de Nova Formalização
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-400 italic font-medium uppercase tracking-widest border border-slate-200 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5" /> Aguardando Assinatura do Emitente
                    </span>
                  )}
                </div>
                <div className="border-t-2 border-slate-900 w-full pt-2">
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                    Assinatura do Emitente / Devedor
                  </p>
                  <p className="text-xs font-black uppercase text-slate-900 mt-0.5">{note.debtor.name}</p>
                  {note.debtor.cpf && <p className="text-[10px] font-mono text-slate-500">CPF: {note.debtor.cpf}</p>}
                </div>
              </div>

              <div className="sm:col-span-4 flex flex-col items-center justify-end text-center border border-slate-200 rounded-xl p-3 bg-slate-50">
                <ShieldCheck className="h-6 w-6 text-[#D4AF37] mb-1" />
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-800">
                  {note.creditor.name || 'GODSHOP'}
                </span>
                <span className="text-[9px] text-slate-500 mt-0.5">
                  {note.isPaid
                    ? 'Título Quitado e Pago'
                    : (canDisplaySignature ? 'Título Vinculado & Assinado' : 'Título Emitido pelo Sistema')}
                </span>
                {signedAt && canDisplaySignature && (
                  <span className="text-[8px] text-emerald-700 font-mono mt-1">
                    {new Date(signedAt).toLocaleString('pt-BR')}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Audit & Integrity Footer */}
          <div className="border-t border-slate-200 pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[9px] text-slate-500 font-mono">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>ID: {note.id}</span>
              <span>Termo: {note.warrantyTermId}</span>
              <span>Versão: v{note.version}</span>
              {formalization?.expressConsent?.confirmed && canDisplaySignature && (
                <span className="text-emerald-700 font-sans font-bold flex items-center gap-1">
                  <CheckCircle2 className="h-3 w-3" /> Confirmação Expressa Registrada
                </span>
              )}
            </div>
            <div
              className="truncate max-w-full sm:max-w-[260px]"
              title={formalization?.documentHash || bundleHash || ''}
            >
              Hash SHA-256: {(formalization?.documentHash || bundleHash || 'PENDENTE').slice(0, 18)}...
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface PromissoryNoteDocumentProps {
  bundle: PromissoryBundle;
  logoImage?: string | null;
  signatureData?: string | null;
  signerName?: string | null;
  signedAt?: string | null;
  signedIp?: string | null;
  integrityStatus: 'unsigned' | 'legacy_signed' | 'formalized_valid' | 'modified_after_signature';
  formalization?: DocumentFormalizationRecord | null;
  printContainerRef?: React.RefObject<HTMLDivElement | null>;
  showIndividualActions?: boolean;
}

export default function PromissoryNoteDocument({
  bundle,
  logoImage,
  signatureData,
  signerName,
  signedAt,
  signedIp,
  integrityStatus,
  formalization,
  printContainerRef,
  showIndividualActions = true,
}: PromissoryNoteDocumentProps) {
  if (!bundle.hasPromissory || bundle.notes.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2 text-slate-600">
        <FileText className="h-10 w-10 text-slate-300 mx-auto" />
        <p className="font-bold text-slate-800 text-sm">Nenhuma Nota Promissória aplicável</p>
        <p className="text-xs text-slate-500 max-w-md mx-auto">{bundle.reason}</p>
      </div>
    );
  }

  return (
    <div ref={printContainerRef} className="space-y-8 bg-white">
      {bundle.notes.map((note) => (
        <SinglePromissoryCard
          key={note.id}
          note={note}
          logoImage={logoImage}
          signatureData={signatureData}
          signerName={signerName}
          signedAt={signedAt}
          signedIp={signedIp}
          integrityStatus={integrityStatus}
          formalization={formalization}
          bundleHash={bundle.documentHash}
          showIndividualActions={showIndividualActions}
        />
      ))}
    </div>
  );
}
