import React, { useRef, useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { ShieldCheck, PenTool, RotateCcw, FileText, Smartphone, Calendar, DollarSign, MapPin, User, Check, RefreshCw, X, CheckCircle2, Download, Printer, ChevronDown, ChevronUp, Lock, Camera } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '../lib/supabase';
import { getCloudTargetBases } from '../services/db';
import { broadcastLocalChange } from '../services/realtime';
import { invalidateReadCache } from '../services/smartCache';
import SignatureDisplay, { extractSignatureMetadata } from '../components/SignatureDisplay';
import ClientPhotoCapture from '../components/ClientPhotoCapture';
import PromissoryNoteDocument from '../components/PromissoryNoteDocument';
import {
  EXPRESS_CONSENT_TEXT,
  buildPromissoryBundle,
  checkFormalizationIntegrity,
  createFormalizationRecord,
  formatShortDatePtBR,
  saveStoredFormalizationState,
  syncBundleWithSalePayments,
} from '../lib/promissoryNote';
import { downloadPromissoryElementAsPDF, printPromissoryElement } from '../lib/promissoryPdf';
import { getInstallmentScheduleSummary } from '../lib/dateUtils';
import type { DocumentFormalizationRecord, PromissoryConfig, PromissoryCreditorConfig } from '../types';

interface PublicSaleData {
  id: string;
  sale: any;
  client: any;
  product: any;
  products?: any[];
  warrantyMonths: number;
  warrantyStartDate: string;
  warrantyEndDate: string;
  signature_data?: string;
  signed_at?: string;
  signed_ip?: string;
  client_name?: string;
  client_photo?: string;
  client_photo_captured_at?: string;
  witness1_name?: string;
  witness1_cpf?: string;
  witness1_signature?: string;
  witness2_name?: string;
  witness2_cpf?: string;
  witness2_signature?: string;
  promissoryConfig?: PromissoryConfig;
  creditorConfig?: Partial<PromissoryCreditorConfig>;
  documentVersion?: number;
  formalizationSnapshot?: DocumentFormalizationRecord;
  formalizationHistory?: DocumentFormalizationRecord[];
}

export default function ClientSignature({ id: propId }: { id?: string }) {
  const params = useParams<{ id: string }>();
  const id = propId || params.id;
  const [data, setData] = useState<PublicSaleData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [fullName, setFullName] = useState('');
  const [hasDrawn, setHasDrawn] = useState(false);

  // Witness 1 State
  const [witness1Name, setWitness1Name] = useState('');
  const [witness1Cpf, setWitness1Cpf] = useState('');
  const [hasDrawnWitness1, setHasDrawnWitness1] = useState(false);

  // Witness 2 State
  const [witness2Name, setWitness2Name] = useState('');
  const [witness2Cpf, setWitness2Cpf] = useState('');
  const [hasDrawnWitness2, setHasDrawnWitness2] = useState(false);

  // Client Identification Photo State
  const [clientPhoto, setClientPhoto] = useState('');
  const [clientPhotoCapturedAt, setClientPhotoCapturedAt] = useState<string | undefined>(undefined);
  const [photoFromRegistration, setPhotoFromRegistration] = useState(false);

  // Express Consent & Promissory Viewer State (always unchecked by default)
  const [expressConsentChecked, setExpressConsentChecked] = useState(false);
  const [showFullPromissoryPreview, setShowFullPromissoryPreview] = useState(true);
  const promissoryPrintRef = useRef<HTMLDivElement | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawing = useRef(false);
  const lastX = useRef(0);
  const lastY = useRef(0);

  const witness1CanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingWitness1 = useRef(false);
  const lastXWitness1 = useRef(0);
  const lastYWitness1 = useRef(0);

  const witness2CanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingWitness2 = useRef(false);
  const lastXWitness2 = useRef(0);
  const lastYWitness2 = useRef(0);

  // Fetch contract data
  const fetchContract = async () => {
    setLoading(true);
    
    // 1. Try Express/D1 server API across all configured bases first
    try {
      const apiBases = Array.from(new Set(['', ...getCloudTargetBases()]));
      for (const base of apiBases) {
        try {
          const url = base ? `${base}/api/public-sales/${id}?t=${Date.now()}` : `/api/public-sales/${id}?t=${Date.now()}`;
          const response = await fetch(url, { cache: 'no-store' });
          if (response.ok) {
            const json = await response.json();
            if (json) {
              setData(json);
              if (json.client?.name || json.client_name) {
                setFullName(json.client_name || json.client?.name || '');
              }
              if (json.witness1_name) setWitness1Name(json.witness1_name);
              if (json.witness1_cpf) setWitness1Cpf(json.witness1_cpf);
              if (json.witness2_name) setWitness2Name(json.witness2_name);
              if (json.witness2_cpf) setWitness2Cpf(json.witness2_cpf);

              const sigMeta = extractSignatureMetadata(json.signature_data || json.sale?.signature_data);
              const loadedPhoto =
                json.client_photo ||
                json.signatureInfo?.client_photo ||
                json.sale?.client_photo ||
                json.formalizationSnapshot?.client_photo ||
                json.client?.foto_cliente_url ||
                sigMeta.clientPhoto ||
                '';
              const loadedPhotoAt =
                json.client_photo_captured_at ||
                json.signatureInfo?.client_photo_captured_at ||
                json.sale?.client_photo_captured_at ||
                json.formalizationSnapshot?.client_photo_captured_at ||
                json.client?.foto_cliente_capturada_em ||
                sigMeta.clientPhotoCapturedAt ||
                undefined;
              if (loadedPhoto) {
                setClientPhoto(loadedPhoto);
                setClientPhotoCapturedAt(loadedPhotoAt);
                setPhotoFromRegistration(Boolean(json.client?.foto_cliente_url && loadedPhoto === json.client.foto_cliente_url));
              }

              setLoading(false);
              return;
            }
          }
        } catch {}
      }
    } catch (err: any) {
      console.warn('Server API fetchContract failed, trying Supabase fallback:', err);
    }

    // 2. Fallback reading from Supabase public_sales table directly (skip if id is pairing code)
    try {
      if (!id || id.startsWith('pair_')) {
        setLoading(false);
        return;
      }

      const { data: dbData, error: dbErr } = await supabase
        .from('public_sales')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (!dbErr && dbData) {
        // Handle fallback if columns were stored in signatureInfo
        const sigInfo = dbData.sale_data?.signatureInfo || {};

        let latestSaleRow: any = null;
        try {
          const { data: sRow } = await supabase.from('sales').select('*').eq('id', id).maybeSingle();
          if (sRow) latestSaleRow = sRow;
        } catch (e) {}

        const rawSig = dbData.signature_data || sigInfo.signature_data || latestSaleRow?.signature_data;
        const sigMeta = extractSignatureMetadata(rawSig);
        const loadedPhoto =
          dbData.sale_data?.client_photo ||
          sigInfo.client_photo ||
          latestSaleRow?.client_photo ||
          dbData.sale_data?.formalizationSnapshot?.client_photo ||
          dbData.sale_data?.client?.foto_cliente_url ||
          sigMeta.clientPhoto ||
          '';
        const loadedPhotoAt =
          dbData.sale_data?.client_photo_captured_at ||
          sigInfo.client_photo_captured_at ||
          latestSaleRow?.client_photo_captured_at ||
          dbData.sale_data?.formalizationSnapshot?.client_photo_captured_at ||
          dbData.sale_data?.client?.foto_cliente_capturada_em ||
          sigMeta.clientPhotoCapturedAt ||
          undefined;

        const mappedData: PublicSaleData = {
          ...dbData.sale_data,
          id: dbData.id,
          sale: latestSaleRow ? { ...(dbData.sale_data?.sale || {}), ...latestSaleRow } : dbData.sale_data?.sale,
          promissoryConfig: dbData.sale_data?.promissoryConfig || dbData.sale_data?.sale?.promissory_config,
          creditorConfig: dbData.sale_data?.creditorConfig,
          documentVersion: dbData.sale_data?.documentVersion || 1,
          formalizationSnapshot: dbData.sale_data?.formalizationSnapshot,
          formalizationHistory: dbData.sale_data?.formalizationHistory,
          signature_data: rawSig,
          signed_at: dbData.signed_at || sigInfo.signed_at || latestSaleRow?.signed_at,
          signed_ip: dbData.signed_ip || sigInfo.signed_ip || latestSaleRow?.signed_ip,
          client_name: dbData.client_name || sigInfo.client_name,
          client_photo: loadedPhoto || undefined,
          client_photo_captured_at: loadedPhotoAt,
          witness1_name: dbData.witness1_name || sigInfo.witness1_name,
          witness1_cpf: dbData.witness1_cpf || sigInfo.witness1_cpf,
          witness1_signature: dbData.witness1_signature || sigInfo.witness1_signature,
          witness2_name: dbData.witness2_name || sigInfo.witness2_name,
          witness2_cpf: dbData.witness2_cpf || sigInfo.witness2_cpf,
          witness2_signature: dbData.witness2_signature || sigInfo.witness2_signature
        };

        setData(mappedData);
        if (mappedData.client?.name || mappedData.client_name) {
          setFullName(mappedData.client_name || mappedData.client?.name || '');
        }
        if (loadedPhoto) {
          setClientPhoto(loadedPhoto);
          setClientPhotoCapturedAt(loadedPhotoAt);
          setPhotoFromRegistration(Boolean(mappedData.client?.foto_cliente_url && loadedPhoto === mappedData.client.foto_cliente_url));
        }
        if (mappedData.witness1_name) setWitness1Name(mappedData.witness1_name);
        if (mappedData.witness1_cpf) setWitness1Cpf(mappedData.witness1_cpf);
        if (mappedData.witness2_name) setWitness2Name(mappedData.witness2_name);
        if (mappedData.witness2_cpf) setWitness2Cpf(mappedData.witness2_cpf);
        setLoading(false);
        return;
      }
    } catch (supaErr) {
      console.warn('Supabase fetchContract exception:', supaErr);
    }

    setError('Termo de garantia não localizado no portal de assinaturas.');
    setLoading(false);
  };

  useEffect(() => {
    if (id) {
      fetchContract();
    }
  }, [id]);

  // Dynamically toggle body overflow so standalone public route can scroll smoothly
  useEffect(() => {
    document.body.style.setProperty('overflow', 'auto', 'important');
    document.documentElement.style.setProperty('overflow', 'auto', 'important');
    return () => {
      document.body.style.removeProperty('overflow');
      document.documentElement.style.removeProperty('overflow');
    };
  }, []);

  // Non-passive touch listeners & Pointer Events for mobile canvas drawing (prevents screen scroll/movement)
  useEffect(() => {
    const bindCanvasDrawing = (
      canvas: HTMLCanvasElement | null,
      isDrawingRef: React.MutableRefObject<boolean>,
      lastXRef: React.MutableRefObject<number>,
      lastYRef: React.MutableRefObject<number>,
      setHasDrawnState: (val: boolean) => void
    ) => {
      if (!canvas) return () => {};

      const getCoords = (e: MouseEvent | Touch | PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        return {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top
        };
      };

      const handlePointerDown = (e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch (_) {}
        isDrawingRef.current = true;
        const { x, y } = getCoords(e);
        lastXRef.current = x;
        lastYRef.current = y;
      };

      const handlePointerMove = (e: PointerEvent) => {
        if (!isDrawingRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const { x, y } = getCoords(e);
        ctx.beginPath();
        ctx.moveTo(lastXRef.current, lastYRef.current);
        ctx.lineTo(x, y);
        ctx.stroke();
        lastXRef.current = x;
        lastYRef.current = y;
        setHasDrawnState(true);
      };

      const handlePointerUp = (e: PointerEvent) => {
        if (isDrawingRef.current) {
          isDrawingRef.current = false;
          try {
            canvas.releasePointerCapture(e.pointerId);
          } catch (_) {}
        }
      };

      const handleTouchStart = (e: TouchEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.touches.length > 0) {
          isDrawingRef.current = true;
          const { x, y } = getCoords(e.touches[0]);
          lastXRef.current = x;
          lastYRef.current = y;
        }
      };

      const handleTouchMove = (e: TouchEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isDrawingRef.current || e.touches.length === 0) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const { x, y } = getCoords(e.touches[0]);
        ctx.beginPath();
        ctx.moveTo(lastXRef.current, lastYRef.current);
        ctx.lineTo(x, y);
        ctx.stroke();
        lastXRef.current = x;
        lastYRef.current = y;
        setHasDrawnState(true);
      };

      const handleTouchEnd = (e: TouchEvent) => {
        e.preventDefault();
        e.stopPropagation();
        isDrawingRef.current = false;
      };

      canvas.addEventListener('pointerdown', handlePointerDown);
      canvas.addEventListener('pointermove', handlePointerMove);
      canvas.addEventListener('pointerup', handlePointerUp);
      canvas.addEventListener('pointercancel', handlePointerUp);

      canvas.addEventListener('touchstart', handleTouchStart, { passive: false });
      canvas.addEventListener('touchmove', handleTouchMove, { passive: false });
      canvas.addEventListener('touchend', handleTouchEnd, { passive: false });
      canvas.addEventListener('touchcancel', handleTouchEnd, { passive: false });

      return () => {
        canvas.removeEventListener('pointerdown', handlePointerDown);
        canvas.removeEventListener('pointermove', handlePointerMove);
        canvas.removeEventListener('pointerup', handlePointerUp);
        canvas.removeEventListener('pointercancel', handlePointerUp);

        canvas.removeEventListener('touchstart', handleTouchStart);
        canvas.removeEventListener('touchmove', handleTouchMove);
        canvas.removeEventListener('touchend', handleTouchEnd);
        canvas.removeEventListener('touchcancel', handleTouchEnd);
      };
    };

    const clean1 = bindCanvasDrawing(
      canvasRef.current,
      isDrawing,
      lastX,
      lastY,
      setHasDrawn
    );

    const clean2 = bindCanvasDrawing(
      witness1CanvasRef.current,
      isDrawingWitness1,
      lastXWitness1,
      lastYWitness1,
      setHasDrawnWitness1
    );

    const clean3 = bindCanvasDrawing(
      witness2CanvasRef.current,
      isDrawingWitness2,
      lastXWitness2,
      lastYWitness2,
      setHasDrawnWitness2
    );

    return () => {
      clean1();
      clean2();
      clean3();
    };
  }, [loading, error, data?.signature_data]);

  // Handle canvas drawing size & context configuration
  useEffect(() => {
    const setupCanvas = (canvas: HTMLCanvasElement | null) => {
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        // High DPI canvas scaling
        const rect = canvas.getBoundingClientRect();
        canvas.width = rect.width * 2;
        canvas.height = rect.height * 2;
        ctx.scale(2, 2);
        
        ctx.strokeStyle = '#1e3a8a'; // Deep blue for ink feel
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      }
    };

    if (!loading && !error && !data?.signature_data) {
      setTimeout(() => {
        setupCanvas(canvasRef.current);
        setupCanvas(witness1CanvasRef.current);
        setupCanvas(witness2CanvasRef.current);
      }, 100);
    }
  }, [loading, error, data?.signature_data]);

  // Format currency helpers to avoid dependency problems
  const formatMoney = (value: number | undefined) => {
    if (value === undefined || value === null) return 'R$ 0,00';
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
  };

  const formatDateString = (isoString: string | undefined) => {
    if (!isoString) return '';
    try {
      const date = new Date(isoString);
      return date.toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: 'long',
        year: 'numeric'
      });
    } catch (e) {
      return isoString;
    }
  };

  const formatDateTimeString = (isoString: string | undefined) => {
    if (!isoString) return '';
    try {
      const date = new Date(isoString);
      return date.toLocaleString('pt-BR');
    } catch (e) {
      return isoString;
    }
  };

  // Canvas Drawing Handlers (Supports Mouse and Touch Screen)
  const getCoordinates = (e: React.MouseEvent | React.TouchEvent | TouchEvent, canvas: HTMLCanvasElement | null) => {
    if (!canvas) return { x: 0, y: 0 };

    const rect = canvas.getBoundingClientRect();
    let clientX = 0;
    let clientY = 0;

    if ('touches' in e) {
      if (e.touches.length === 0) return { x: 0, y: 0 };
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = e.clientX;
      clientY = e.clientY;
    }

    return {
      x: clientX - rect.left,
      y: clientY - rect.top
    };
  };

  // Clear canvas functions
  const clearCanvas = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
  };

  const clearCanvasWitness1 = () => {
    const canvas = witness1CanvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawnWitness1(false);
  };

  const clearCanvasWitness2 = () => {
    const canvas = witness2CanvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawnWitness2(false);
  };
  // Submit digital signature (single signature bound to Termo de Garantia and Nota Promissória when applicable)
  const handleSubmitSignature = async () => {
    if (!fullName.trim()) {
      toast.error('Por favor, informe seu nome completo para a assinatura.');
      return;
    }
    if (!clientPhoto) {
      toast.error('É obrigatório tirar ou enviar uma foto do cliente para vincular ao cadastro antes de assinar.');
      return;
    }
    if (!hasDrawn || !canvasRef.current) {
      toast.error('Por favor, desenhe sua assinatura no campo indicado.');
      return;
    }

    const currentBundle = data
      ? buildPromissoryBundle({
          sale: {
            ...(data.sale || {}),
            id: data.sale?.id || data.id,
            document_version: data.documentVersion || data.sale?.document_version || 1,
          },
          client: data.client,
          products: data.products,
          singleProduct: data.product,
          warrantyMonths: data.warrantyMonths,
          warrantyStartDate: data.warrantyStartDate,
          warrantyEndDate: data.warrantyEndDate,
          config: {
            ...(data.promissoryConfig || data.sale?.promissory_config || {}),
            creditorOverride: data.creditorConfig || data.promissoryConfig?.creditorOverride,
          },
        })
      : null;

    if (currentBundle?.hasPromissory && !expressConsentChecked) {
      toast.error('É necessário confirmar expressamente a ciência do Termo de Garantia e da Nota Promissória antes de assinar.');
      return;
    }

    setSigning(true);
    const toastId = toast.loading('Processando e vinculando assinatura eletrônica e foto...');

    try {
      // Extract canvas image data
      const canvas = canvasRef.current;
      const signature_data = canvas.toDataURL('image/png');
      const effectivePhotoCapturedAt = clientPhotoCapturedAt || new Date().toISOString();

      const witness1_signature = hasDrawnWitness1 && witness1CanvasRef.current ? witness1CanvasRef.current.toDataURL('image/png') : undefined;
      const witness2_signature = hasDrawnWitness2 && witness2CanvasRef.current ? witness2CanvasRef.current.toDataURL('image/png') : undefined;

      // Try fetching public client IP
      let clientIp = 'IP desconhecido';
      try {
        const ipRes = await fetch('https://api.ipify.org?format=json');
        if (ipRes.ok) {
          const ipJson = await ipRes.json();
          if (ipJson.ip) clientIp = ipJson.ip;
        }
      } catch (e) {
        console.warn('Could not fetch public IP client-side:', e);
      }

      const signedAt = new Date().toISOString();
      const formalizationRecord = currentBundle
        ? createFormalizationRecord({
            bundle: currentBundle,
            sale: data?.sale,
            client: {
              ...(data?.client || {}),
              foto_cliente_url: clientPhoto,
              foto_cliente_capturada_em: effectivePhotoCapturedAt,
            },
            signerName: fullName,
            signatureData: signature_data,
            signedAt,
            signedIp: clientIp,
            clientPhoto,
            clientPhotoCapturedAt: effectivePhotoCapturedAt,
            expressConsentConfirmed: expressConsentChecked,
            expressConsentText: EXPRESS_CONSENT_TEXT,
            witness1_name: witness1Name || null,
            witness1_cpf: witness1Cpf || null,
            witness1_signature: witness1_signature || null,
            witness2_name: witness2Name || null,
            witness2_cpf: witness2Cpf || null,
            witness2_signature: witness2_signature || null,
          })
        : undefined;

      const existingHistory = Array.isArray(data?.formalizationHistory) ? data.formalizationHistory : [];
      const nextHistory = formalizationRecord
        ? [
            ...existingHistory.map((h) => ({ ...h, status: 'superseded' as const })),
            formalizationRecord,
          ]
        : existingHistory;

      if (id && formalizationRecord) {
        saveStoredFormalizationState(id, {
          document_version: formalizationRecord.version,
          formalization_snapshot: formalizationRecord,
          formalization_history: nextHistory,
          promissory_config: data?.promissoryConfig || data?.sale?.promissory_config,
        });
      }

      let supabaseSuccess = false;

      try {
        // 1. Try writing directly to Supabase public_sales table first
        const signatureInfoToSave = {
          signature_data,
          signed_at: signedAt,
          signed_ip: clientIp,
          client_name: fullName,
          client_photo: clientPhoto,
          client_photo_captured_at: effectivePhotoCapturedAt,
          witness1_name: witness1Name || null,
          witness1_cpf: witness1Cpf || null,
          witness1_signature: witness1_signature || null,
          witness2_name: witness2Name || null,
          witness2_cpf: witness2Cpf || null,
          witness2_signature: witness2_signature || null
        };

        const { client_photo: _ignoredPhoto, client_photo_captured_at: _ignoredPhotoAt, ...publicSalesColumns } = signatureInfoToSave;

        const updatedClientPayload = {
          ...(data?.client || {}),
          foto_cliente_url: clientPhoto,
          foto_cliente_capturada_em: effectivePhotoCapturedAt,
        };

        let updateData: any = {
          ...publicSalesColumns,
          sale_data: {
            ...data,
            client: updatedClientPayload,
            client_photo: clientPhoto,
            client_photo_captured_at: effectivePhotoCapturedAt,
            signatureInfo: signatureInfoToSave,
            documentVersion: formalizationRecord?.version || data?.documentVersion || 1,
            formalizationSnapshot: formalizationRecord,
            formalizationHistory: nextHistory,
            expressConsent: formalizationRecord?.expressConsent,
          }
        };

        const { error: dbErr } = await supabase.from('public_sales').update(updateData).eq('id', id);

        if (!dbErr) {
          try {
            await supabase.from('sales').update({
              signature_data: JSON.stringify({
                signature: signature_data,
                signedAt,
                signedIp: clientIp,
                clientName: fullName,
                clientPhoto,
                clientPhotoCapturedAt: effectivePhotoCapturedAt,
                witness1Name: witness1Name || null,
                witness1Cpf: witness1Cpf || null,
                witness1Signature: witness1_signature || null,
                witness2Name: witness2Name || null,
                witness2Cpf: witness2Cpf || null,
                witness2Signature: witness2_signature || null,
                formalizationId: formalizationRecord?.formalizationId,
                documentHash: formalizationRecord?.documentHash,
                documentVersion: formalizationRecord?.version,
              }),
              signed_at: signedAt,
              signed_ip: clientIp
            }).eq('id', id);
          } catch (salesUpdateErr) {
            console.warn('Could not update sales table in Supabase directly:', salesUpdateErr);
          }

          // Best-effort sync of client photo back to Supabase clients table
          if (data?.client?.id) {
            try {
              const clientPatch: Record<string, any> = {
                foto_cliente_url: clientPhoto,
                foto_cliente_capturada_em: effectivePhotoCapturedAt,
              };
              const { error: clientPatchErr } = await supabase
                .from('clients')
                .update(clientPatch)
                .eq('id', data.client.id);
              if (clientPatchErr) {
                console.warn('Optional Supabase clients photo column sync skipped:', clientPatchErr.message);
              }
            } catch (clientSyncErr) {
              console.warn('Could not update clients photo in Supabase:', clientSyncErr);
            }
          }

          // Fetch updated record from Supabase to update state
          const { data: dbData } = await supabase
            .from('public_sales')
            .select('*')
            .eq('id', id)
            .maybeSingle();

          if (dbData) {
            const mappedData: PublicSaleData = {
              ...data,
              ...dbData.sale_data,
              id: dbData.id,
              client: dbData.sale_data?.client || updatedClientPayload,
              client_photo: dbData.sale_data?.client_photo || clientPhoto,
              client_photo_captured_at: dbData.sale_data?.client_photo_captured_at || effectivePhotoCapturedAt,
              signature_data: dbData.signature_data,
              signed_at: dbData.signed_at,
              signed_ip: dbData.signed_ip,
              client_name: dbData.client_name,
              witness1_name: dbData.witness1_name,
              witness1_cpf: dbData.witness1_cpf,
              witness1_signature: dbData.witness1_signature,
              witness2_name: dbData.witness2_name,
              witness2_cpf: dbData.witness2_cpf,
              witness2_signature: dbData.witness2_signature,
              formalizationSnapshot: dbData.sale_data?.formalizationSnapshot || formalizationRecord,
              formalizationHistory: dbData.sale_data?.formalizationHistory || nextHistory,
              documentVersion: dbData.sale_data?.documentVersion || formalizationRecord?.version || 1,
            };
            setData(mappedData);
            supabaseSuccess = true;
            toast.success(
              currentBundle?.hasPromissory
                ? 'Termo de Garantia, Foto e Nota Promissória assinados e vinculados com sucesso!'
                : 'Termo e Foto vinculados com sucesso!',
              { id: toastId }
            );
          }
        } else {
          console.warn('Supabase signature update failed, falling back to local Express server:', dbErr);
        }
      } catch (supaErr) {
        console.warn('Supabase signature update exception, falling back to local Express server:', supaErr);
      }

      // 2. Redundant sync to Express/D1 /api/public-sales/:id/sign across all configured bases
      const signPayload = JSON.stringify({
        signature_data,
        client_name: fullName,
        client_photo: clientPhoto,
        client_photo_captured_at: effectivePhotoCapturedAt,
        witness1_name: witness1Name,
        witness1_cpf: witness1Cpf,
        witness1_signature,
        witness2_name: witness2Name,
        witness2_cpf: witness2Cpf,
        witness2_signature,
        formalization_snapshot: formalizationRecord,
        express_consent: formalizationRecord?.expressConsent,
        document_version: formalizationRecord?.version || 1,
      });

      const bases = Array.from(new Set(['', ...getCloudTargetBases()]));
      let anyEndpointOk = false;
      let latestServerData: any = null;

      await Promise.all(
        bases.map(async (base) => {
          try {
            const url = base ? `${base}/api/public-sales/${id}/sign` : `/api/public-sales/${id}/sign`;
            const response = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: signPayload,
            });
            if (response.ok) {
              anyEndpointOk = true;
              const result = await response.json().catch(() => null);
              if (result?.data && !latestServerData) {
                latestServerData = result.data;
              }
            }
          } catch {}
        })
      );

      if (latestServerData) {
        setData(latestServerData);
      }
      if (anyEndpointOk || supabaseSuccess) {
        invalidateReadCache('sales');
        invalidateReadCache('public_sales');
        broadcastLocalChange('sales');
        if (!supabaseSuccess) {
          toast.success(
            currentBundle?.hasPromissory
              ? 'Termo de Garantia, Foto e Nota Promissória assinados e vinculados com sucesso!'
              : 'Termo e Foto vinculados com sucesso!',
            { id: toastId }
          );
        }
      } else {
        throw new Error('Falha ao registrar assinatura no servidor.');
      }
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || 'Erro ao processar assinatura eletrônica.', { id: toastId });
    } finally {
      setSigning(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 p-6 text-center">
        <div className="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mb-4"></div>
        <h3 className="text-lg font-bold text-slate-800">Carregando Termo de Garantia</h3>
        <p className="text-slate-500 max-w-sm text-sm mt-1">Aguarde enquanto carregamos as informações e validamos o protocolo com a loja...</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 p-6 text-center">
        <div className="bg-red-50 p-4 rounded-full text-red-600 mb-4 border border-red-100">
          <X className="h-8 w-8" />
        </div>
        <h3 className="text-xl font-bold text-slate-800">Acesso Não Localizado</h3>
        <p className="text-slate-500 max-w-sm text-sm mt-1 mb-6">
          {error || 'Não conseguimos carregar as informações do termo de garantia.'}
        </p>
        <button 
          onClick={fetchContract}
          className="bg-blue-600 hover:bg-blue-700 text-white font-medium px-6 py-2.5 rounded-lg flex items-center gap-2 transition-all"
        >
          <RefreshCw className="h-4 w-4" />
          Tentar Novamente
        </button>
      </div>
    );
  }

  const { sale, client, product, warrantyMonths, warrantyStartDate, warrantyEndDate } = data;
  const isSigned = !!data.signature_data;

  const liveBundle = buildPromissoryBundle({
    sale: {
      ...(sale || {}),
      id: sale?.id || data.id,
      document_version: data.documentVersion || sale?.document_version || 1,
    },
    client,
    products: data.products,
    singleProduct: product,
    warrantyMonths,
    warrantyStartDate,
    warrantyEndDate,
    config: {
      ...(data.promissoryConfig || sale?.promissory_config || {}),
      creditorOverride: data.creditorConfig || data.promissoryConfig?.creditorOverride,
    },
  });

  const integrity = checkFormalizationIntegrity(
    {
      ...(sale || {}),
      id: sale?.id || data.id,
      document_version: data.documentVersion || sale?.document_version || 1,
    },
    liveBundle,
    data.formalizationSnapshot,
    isSigned
  );

  const displayBundle = syncBundleWithSalePayments(liveBundle, sale || { id: data.id });

  const handleDownloadClientPromissoryPDF = async () => {
    if (!promissoryPrintRef.current) return;
    const cleanName = (client?.name || 'Cliente').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 20);
    await downloadPromissoryElementAsPDF(
      promissoryPrintRef.current,
      `Nota_Promissoria_${cleanName}_v${displayBundle.version}.pdf`,
      `Nota Promissória GODSHOP - ${client?.name || 'Cliente'}`
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4 md:px-6">
      <div className="max-w-3xl mx-auto space-y-6">
        
        {/* Header Branding */}
        <div className="bg-white rounded-2xl border shadow-sm p-6 flex flex-col items-center text-center">
          <div className="h-16 w-16 rounded-2xl overflow-hidden border border-slate-200 shadow-sm mb-3 bg-black flex items-center justify-center">
            <img
              src={localStorage.getItem('app_logo') || '/logo.png'}
              alt="Logo GODSHOP"
              className="h-full w-full object-cover"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          </div>
          <h1 className="text-3xl font-black tracking-[0.15em] text-slate-950 uppercase">GOD SHOP</h1>
          <p className="text-sm font-bold text-blue-600 uppercase tracking-widest mt-1">Portal de Assinatura Eletrônica</p>
          <p className="text-xs text-slate-400 mt-2">
            {displayBundle.hasPromissory
              ? 'Termo de Garantia e Nota Promissória Vinculada'
              : 'Protocolo Digital de Garantia Homologado'}
          </p>
        </div>

        {/* Audit Status Panel */}
        {isSigned ? (
          <div className="bg-emerald-50 border-2 border-emerald-500 rounded-3xl p-8 text-emerald-950 flex flex-col items-center justify-center gap-6 shadow-xl relative overflow-hidden text-center">
            <div className="absolute top-0 right-0 p-4 opacity-10">
              <ShieldCheck className="h-32 w-32" />
            </div>
            <div className="bg-emerald-500 text-white p-6 rounded-full shadow-lg z-10 animate-in zoom-in duration-500">
              <CheckCircle2 className="h-16 w-16" />
            </div>
            <div className="z-10 space-y-3">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-600 text-white text-[11px] font-black uppercase tracking-wider shadow-sm">
                <CheckCircle2 className="h-3.5 w-3.5" /> Assinatura Feita com Sucesso
              </div>
              <h4 className="font-black text-2xl tracking-tight">Assinatura Confirmada!</h4>
              <p className="text-emerald-800 font-medium max-w-lg">
                {displayBundle.hasPromissory
                  ? 'Seu Termo de Garantia e a(s) Nota(s) Promissória(s) vinculada(s) foram assinados e formalizados com sucesso. A loja já foi notificada!'
                  : 'Sua assinatura foi concluída e sua garantia está ativa! A equipe GODSHOP já recebeu a confirmação.'}
              </p>
              <div className="inline-block mt-4 bg-white/70 p-4 rounded-xl text-left border border-emerald-200 max-w-full">
                <div className="text-xs font-mono text-emerald-900 space-y-1.5">
                  <p>• Status: <span className="font-bold text-emerald-700">Assinatura Concluída</span></p>
                  <p>• Assinado por: <span className="font-bold">{data.client_name || client?.name}</span></p>
                  <p>• Data/Hora: <span className="font-bold">{formatDateTimeString(data.signed_at)}</span></p>
                  <p>• Validação: <span className="font-bold">Assinatura Eletrônica Autenticada</span></p>
                  <p>• Termo Nº: <span className="font-bold">{displayBundle.warrantyTermId}</span></p>
                  {displayBundle.hasPromissory && (
                    <p>• Nota(s) Promissória(s): <span className="font-bold">{displayBundle.notes.map((n) => n.noteNumber).join(', ')}</span></p>
                  )}
                  {data.formalizationSnapshot?.documentHash && (
                    <p className="break-all">• Hash SHA-256: <span className="font-bold">{data.formalizationSnapshot.documentHash.slice(0, 28)}...</span></p>
                  )}
                </div>
              </div>
              {displayBundle.hasPromissory && (
                <div className="flex flex-wrap justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={handleDownloadClientPromissoryPDF}
                    className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-4 py-2 rounded-lg flex items-center gap-1.5 shadow cursor-pointer"
                  >
                    <Download className="h-4 w-4 text-[#D4AF37]" /> Baixar Nota Promissória (PDF)
                  </button>
                  <button
                    type="button"
                    onClick={() => promissoryPrintRef.current && printPromissoryElement(promissoryPrintRef.current)}
                    className="bg-white hover:bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs font-bold px-4 py-2 rounded-lg flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="h-4 w-4" /> Imprimir Promissória
                  </button>
                </div>
              )}
              {(data.creditorConfig?.phone || localStorage.getItem('auto_store_phone')) && (
                <div className="pt-1 flex justify-center">
                  <a
                    href={`https://api.whatsapp.com/send?phone=${String(data.creditorConfig?.phone || localStorage.getItem('auto_store_phone') || '').replace(/\D/g, '')}&text=${encodeURIComponent(
                      `Olá GODSHOP! ✅ Assinatura concluída com sucesso!\nCliente: ${data.client_name || client?.name || ''}\nTermo Nº: ${displayBundle.warrantyTermId}\nData/Hora: ${formatDateTimeString(data.signed_at)}`
                    )}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2 rounded-lg shadow transition"
                  >
                    <CheckCircle2 className="h-4 w-4" /> Enviar Confirmação para a Loja
                  </a>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-amber-950 flex flex-col md:flex-row items-center gap-4">
            <div className="bg-amber-500 text-white p-3 rounded-full shadow-lg animate-pulse">
              <PenTool className="h-6 w-6" />
            </div>
            <div className="text-center md:text-left space-y-1">
              <h4 className="font-bold text-base md:text-lg">
                {displayBundle.hasPromissory
                  ? 'Aguardando sua Assinatura (Termo de Garantia + Nota Promissória)'
                  : 'Aguardando sua Assinatura'}
              </h4>
              <p className="text-xs text-amber-700 font-medium">
                {displayBundle.hasPromissory
                  ? 'Leia atentamente o Termo de Garantia e a Nota Promissória vinculada abaixo. Sua única assinatura eletrônica será vinculada a ambos os documentos após sua confirmação expressa.'
                  : 'Por favor, leia atentamente todos os termos descritos abaixo e assine eletronicamente na área indicada ao final do documento.'}
              </p>
            </div>
          </div>
        )}

        {/* Contract Contents Card */}
        <div className="bg-white rounded-2xl border shadow-sm p-6 md:p-10 text-slate-900 space-y-8">
          <div className="border-b pb-6 text-center">
            <h2 className="text-xl font-bold uppercase tracking-wider text-slate-900">Termo de Garantia e Contrato de Compra</h2>
            <p className="text-xs text-slate-500 mt-1">Este termo estabelece a cobertura e as cláusulas acordadas para o produto comercializado.</p>
          </div>

          {/* Section 1: Customer Info */}
          <section className="space-y-3">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2 border-b pb-2">
              <User className="h-4 w-4 text-slate-400" />
              Dados do Cliente
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm text-slate-700">
              <p><span className="font-semibold text-slate-900">Nome completo:</span> {client?.name}</p>
              <p><span className="font-semibold text-slate-900">Telefone:</span> {client?.phone || 'Não informado'}</p>
              {client?.cpf && <p><span className="font-semibold text-slate-900">CPF:</span> {client.cpf}</p>}
              {client?.email && <p><span className="font-semibold text-slate-900">E-mail:</span> {client.email}</p>}
              {(client?.street || client?.number || client?.neighborhood) && (
                <p className="md:col-span-2">
                  <span className="font-semibold text-slate-900">Endereço:</span> {client.street}{client.number ? `, ${client.number}` : ''}{client.neighborhood ? ` - ${client.neighborhood}` : ''}
                  {client.complement && ` (${client.complement})`}
                </p>
              )}
            </div>
          </section>

          {/* Section 2: Product Info */}
          <section className="space-y-3">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2 border-b pb-2">
              <Smartphone className="h-4 w-4 text-slate-400" />
              Detalhes do Aparelho / Equipamento
            </h3>
            <div className="space-y-3">
              {data.products && data.products.length > 0 ? (
                data.products.map((it: any, idx: number) => (
                  <div key={idx} className="p-3 border rounded-xl bg-slate-50/50">
                    <p className="font-bold text-slate-900">{it.model || it.name}</p>
                    <div className="grid grid-cols-2 gap-2 mt-1 text-xs text-slate-500">
                      {it.storage && <p><span>Armazenamento:</span> {it.storage}</p>}
                      {it.color && <p><span>Cor:</span> {it.color}</p>}
                      {it.imei && <p className="col-span-2"><span>IMEI/Serial:</span> {it.imei}</p>}
                      {it.condition && <p className="capitalize"><span>Condição:</span> {it.condition}</p>}
                    </div>
                  </div>
                ))
              ) : (sale?.items && sale.items.length > 0) ? (
                sale.items.map((it: any, idx: number) => (
                  <div key={idx} className="p-3 border rounded-xl bg-slate-50/50">
                    <p className="font-bold text-slate-900">{it.name || it.model}</p>
                    <p className="text-xs text-slate-500 uppercase font-medium">{it.type}</p>
                  </div>
                ))
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm text-slate-700">
                  <p><span className="font-semibold text-slate-900">Modelo:</span> {product?.model}</p>
                  {product?.imei && <p><span className="font-semibold text-slate-900">IMEI / Serial:</span> <span className="font-mono">{product.imei}</span></p>}
                  {product?.storage && <p><span className="font-semibold text-slate-900">Armazenamento:</span> {product.storage}</p>}
                  {product?.color && <p><span className="font-semibold text-slate-900">Cor:</span> {product.color}</p>}
                  {product?.version && <p><span className="font-semibold text-slate-900">Versão:</span> {product.version}</p>}
                  <p><span className="font-semibold text-slate-900">Condição física:</span> <span className="capitalize">{product?.condition || 'Seminovo'}</span></p>
                </div>
              )}
            </div>
          </section>

          {/* Section 3: Sale Details */}
          <section className="space-y-3">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2 border-b pb-2">
              <DollarSign className="h-4 w-4 text-slate-400" />
              Dados de Venda e Pagamento
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm text-slate-700">
              <p><span className="font-semibold text-slate-900">Data da Compra:</span> {formatDateString(sale?.sale_date)}</p>
              <p><span className="font-semibold text-slate-900">Valor do Equipamento:</span> {formatMoney(sale?.sell_price)}</p>
              {sale?.down_payment && sale.down_payment > 0 ? (
                <>
                  <p><span className="font-semibold text-slate-900">Valor de Entrada:</span> {formatMoney(sale.down_payment)}</p>
                  <p><span className="font-semibold text-slate-900">Saldo Restante:</span> {formatMoney(sale.sell_price - sale.down_payment)}</p>
                </>
              ) : null}
              <p className="md:col-span-2">
                <span className="font-semibold text-slate-900">Forma de Pagamento acordada:</span> {sale?.payment_method}
                {sale?.installments && sale.installments > 1 && (
                  ` (${sale.installments}x ${sale.installment_frequency === 'Semanal' ? 'Semanal' : (sale.installment_frequency === 'Quinzenal' ? 'Quinzenal' : 'Mensal')})`
                )}
              </p>
            </div>

            {sale?.installments && sale.installments > 1 && (
              <div className="bg-slate-50 p-4 rounded-xl border mt-3 space-y-2 text-sm">
                <p className="font-bold text-slate-800">Plano de Parcelamento Ativo:</p>
                <p className="font-semibold text-blue-700">
                  {getInstallmentScheduleSummary((sale.sell_price || 0) - (sale.down_payment || 0), sale.installments).label} ({sale.installment_frequency === 'Semanal' ? 'Semanais' : (sale.installment_frequency === 'Quinzenal' ? 'Quinzenais' : 'Mensais')})
                </p>
                <p className="text-[11px] text-slate-500 leading-normal">
                  * A entrada de {formatMoney(sale.down_payment || 0)} foi devidamente abatida do saldo parcelado. Os pagamentos deverão ser realizados nos respectivos vencimentos para evitar mora.
                </p>
              </div>
            )}
          </section>

          {/* Section 4: Warranty terms */}
          <section className="space-y-3">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2 border-b pb-2">
              <FileText className="h-4 w-4 text-slate-400" />
              Cláusulas de Garantia Legal e Comercial
            </h3>
            <div className="bg-slate-50 p-4 rounded-xl border text-xs text-slate-600 space-y-3 leading-relaxed">
              <p>1. <strong>Prazo e Cobertura:</strong> Este aparelho possui garantia de {warrantyMonths} meses, cobrindo exclusivamente defeitos de hardware decorrentes de fabricação. A garantia é válida de {formatDateString(warrantyStartDate)} até {formatDateString(warrantyEndDate)}.</p>
              <p>2. <strong>Exclusões da Garantia:</strong> Não cobrimos em hipótese alguma danos causados por quedas, batidas, tela quebrada ou riscada, trincados, contato com líquidos (água/umidade/oxidação), uso de carregadores paralelos, jailbreak ou software malicioso, nem violações de segurança. <strong className="text-red-700 bg-red-50 px-1 border border-red-100 rounded">ATENÇÃO: Caso o aparelho apresente qualquer sinal físico de dano ou marcas de queda, a cobertura de garantia é perdida imediatamente. O aparelho deve estar no mesmo perfeito estado de conservação em que foi retirado.</strong></p>
              <p>3. <strong>Violação de Selos:</strong> Selos internos e externos rompidos ou removidos anulam imediatamente a cobertura técnica de garantia.</p>
              <p>4. <strong>Backup de Dados:</strong> É de responsabilidade do comprador a preservação de seus dados e mídias. Não nos responsabilizamos por perdas de informações.</p>
            </div>
          </section>

          {/* Section 5: Domain Reserve Clause (if installments exist) */}
          {((sale?.installments && sale.installments > 1) || sale?.payment_method?.toLowerCase().includes('promissória') || sale?.payment_method?.toLowerCase().includes('carnê')) && (
            <section className="space-y-3">
              <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2 border-b pb-2">
                <ShieldCheck className="h-4 w-4 text-slate-400" />
                Reserva de Domínio e Inadimplência
              </h3>
              <div className="bg-slate-50 p-4 rounded-xl border text-xs text-slate-600 space-y-2.5 leading-relaxed">
                <p>O aparelho objeto deste contrato é vendido sob <strong>Reserva de Domínio</strong> (Art. 521 do Código Civil), permanecendo em propriedade resolúvel do vendedor até que todas as parcelas e encargos sejam quitados integralmente pelo comprador.</p>
                <p>O comprador assume a posse direta e o encargo de depositário, ficando proibido de doar, alienar, vender ou empenhar o aparelho antes da quitação total das obsoletas obrigações contratuais.</p>
                <p>O atraso de qualquer parcela por mais de 10 (dez) dias autoriza o vendedor a declarar antecipadamente vencidas as obrigações e exigir o saldo total restante ou reaver o produto de forma imediata.</p>
              </div>
            </section>
          )}

          {/* Termo de Aceite */}
          <section className="space-y-3">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2 border-b pb-2">
              <Check className="h-4 w-4 text-slate-400" />
              Termo de Aceite
            </h3>
            <div className="bg-slate-50 p-4 rounded-xl border text-xs text-slate-600 leading-relaxed text-justify">
              Declaro que conferi pessoalmente o produto, seus acessórios e seu funcionamento, incluindo os itens marcados como "Verificado" neste checklist. Confirmo que o equipamento foi entregue nas condições descritas e concordo que este checklist e as fotografias anexadas passam a integrar o Termo de Garantia e o Contrato de Compra e Venda para todos os efeitos legais.
            </div>
          </section>

          {/* Promissory Note Integrated Viewer (presented BEFORE signature capture so buyer reads both documents first) */}
          {displayBundle.hasPromissory && (
            <section className="pt-6 border-t border-dashed space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b pb-4">
                <div>
                  <h2 className="text-lg font-black uppercase tracking-wider text-slate-900 flex items-center gap-2">
                    <FileText className="h-5 w-5 text-[#D4AF37]" />
                    Nota Promissória Vinculada ({displayBundle.notes.length} {displayBundle.notes.length === 1 ? 'Título' : 'Títulos'})
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Modalidade: <strong>{displayBundle.mode === 'single' ? 'Nota Promissória Única' : 'Uma Nota por Parcela'}</strong> · Saldo a Formalizar: <strong>{formatMoney(displayBundle.totalPendingDebt)}</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowFullPromissoryPreview((prev) => !prev)}
                  className="text-xs font-bold text-blue-700 hover:text-blue-900 bg-blue-50 px-3 py-2 rounded-lg flex items-center gap-1.5 w-fit cursor-pointer"
                >
                  {showFullPromissoryPreview ? (
                    <>
                      <ChevronUp className="h-4 w-4" /> Recolher Títulos
                    </>
                  ) : (
                    <>
                      <ChevronDown className="h-4 w-4" /> Visualizar Nota(s) Promissória(s)
                    </>
                  )}
                </button>
              </div>

              {/* Installment & Maturity Quick Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 text-xs">
                {displayBundle.notes.map((n) => (
                  <div
                    key={n.id}
                    className={`border rounded-xl p-3 flex flex-col justify-between ${
                      n.isPaid
                        ? 'border-emerald-300 bg-emerald-50/70'
                        : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-500 font-semibold">
                      <span>{n.isSingleNote ? 'Nota Única' : `Parcela ${n.installmentIndex}/${displayBundle.installmentsCount}`}</span>
                      <span className="font-mono">{formatShortDatePtBR(n.dueDate)}</span>
                    </div>
                    <p className="text-base font-black text-slate-900 mt-1 tabular-nums">{formatMoney(n.amount)}</p>
                    <div className="flex items-center justify-between gap-1 mt-0.5">
                      <p className="text-[10px] font-mono text-slate-400">{n.noteNumber}</p>
                      {n.isPaid && (
                        <span className="text-[9px] font-black uppercase text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                          Quitada e Paga
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {showFullPromissoryPreview && (
                <div className="pt-2">
                  <PromissoryNoteDocument
                    bundle={displayBundle}
                    logoImage={localStorage.getItem('app_logo') || '/logo.png'}
                    signatureData={data.signature_data}
                    signerName={data.client_name || client?.name}
                    signedAt={data.signed_at}
                    signedIp={data.signed_ip}
                    integrityStatus={integrity.status}
                    formalization={data.formalizationSnapshot}
                    printContainerRef={promissoryPrintRef}
                    showIndividualActions={isSigned}
                  />
                </div>
              )}
            </section>
          )}

          {/* Signature Rendering / Signature Input */}
          <div className="pt-8 border-t border-dashed space-y-6">
            {isSigned ? (
              // Document is already signed
              <div className="space-y-6">
                <div className="flex flex-col items-center justify-center p-6 border-2 border-dashed border-emerald-300 bg-emerald-50/20 rounded-2xl space-y-4">
                  <div className="text-center space-y-1">
                    <div className="text-emerald-600 font-bold text-sm uppercase tracking-wider flex items-center justify-center gap-1">
                      <Check className="h-5 w-5" />
                      Assinado Eletronicamente
                    </div>
                    <p className="text-xs text-slate-500">Representação gráfica das assinaturas capturadas no portal:</p>
                  </div>
                  
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6 w-full pt-4">
                    {/* Buyer Signature */}
                    <div className="flex flex-col items-center p-4 bg-white border rounded-xl shadow-sm">
                      <span className="text-[10px] uppercase font-bold text-slate-500 mb-2">Comprador</span>
                      {data.signature_data && (
                        <SignatureDisplay 
                          signatureData={data.signature_data} 
                          signerName={data.client_name || client?.name}
                          alt="Assinatura do Cliente" 
                          className="max-h-20 object-contain"
                        />
                      )}
                      <p className="text-xs font-semibold text-slate-800 mt-2 text-center truncate w-full">{data.client_name || client?.name}</p>
                    </div>

                    {/* Witness 1 Signature */}
                    {data.witness1_signature ? (
                      <div className="flex flex-col items-center p-4 bg-white border rounded-xl shadow-sm">
                        <span className="text-[10px] uppercase font-bold text-slate-500 mb-2">Testemunha 1</span>
                        <SignatureDisplay 
                          signatureData={data.witness1_signature} 
                          signerName={data.witness1_name}
                          alt="Assinatura da Testemunha 1" 
                          className="max-h-20 object-contain"
                          fallbackClassName="text-sm text-blue-900 -rotate-2 font-bold"
                        />
                        <p className="text-xs font-semibold text-slate-800 mt-2 text-center truncate w-full">{data.witness1_name}</p>
                        {data.witness1_cpf && <p className="text-[10px] text-slate-400">CPF: {data.witness1_cpf}</p>}
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center p-4 bg-slate-50 border border-dashed rounded-xl text-slate-400 text-xs text-center">
                        Sem Testemunha 1
                      </div>
                    )}

                    {/* Witness 2 Signature */}
                    {data.witness2_signature ? (
                      <div className="flex flex-col items-center p-4 bg-white border rounded-xl shadow-sm">
                        <span className="text-[10px] uppercase font-bold text-slate-500 mb-2">Testemunha 2</span>
                        <SignatureDisplay 
                          signatureData={data.witness2_signature} 
                          signerName={data.witness2_name}
                          alt="Assinatura da Testemunha 2" 
                          className="max-h-20 object-contain"
                          fallbackClassName="text-sm text-blue-900 -rotate-2 font-bold"
                        />
                        <p className="text-xs font-semibold text-slate-800 mt-2 text-center truncate w-full">{data.witness2_name}</p>
                        {data.witness2_cpf && <p className="text-[10px] text-slate-400">CPF: {data.witness2_cpf}</p>}
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center p-4 bg-slate-50 border border-dashed rounded-xl text-slate-400 text-xs text-center">
                        Sem Testemunha 2
                      </div>
                    )}
                  </div>

                  {(() => {
                    const sigMeta = extractSignatureMetadata(data.signature_data);
                    const signedPhotoUrl =
                      data.client_photo ||
                      data.formalizationSnapshot?.client_photo ||
                      data.client?.foto_cliente_url ||
                      sigMeta.clientPhoto ||
                      clientPhoto;
                    const signedPhotoAt =
                      data.client_photo_captured_at ||
                      data.formalizationSnapshot?.client_photo_captured_at ||
                      data.client?.foto_cliente_capturada_em ||
                      sigMeta.clientPhotoCapturedAt ||
                      clientPhotoCapturedAt;
                    if (!signedPhotoUrl) return null;
                    return (
                      <div className="w-full max-w-md bg-white border border-emerald-200 rounded-xl p-4 flex items-center gap-4 shadow-sm">
                        <img
                          src={signedPhotoUrl}
                          alt="Foto de identificação do cliente"
                          className="h-20 w-20 rounded-xl object-cover border border-slate-200 shrink-0"
                        />
                        <div className="text-left space-y-1">
                          <div className="flex items-center gap-1.5 text-emerald-700 text-xs font-bold uppercase tracking-wider">
                            <Camera className="h-3.5 w-3.5" /> Foto Vinculada ao Cadastro
                          </div>
                          <p className="text-xs text-slate-600 leading-snug">
                            Imagem registrada e vinculada ao cadastro e contrato para fins de validação de identidade e eventual acionamento às autoridades competentes.
                          </p>
                          {signedPhotoAt && (
                            <p className="text-[11px] font-mono text-slate-400">
                              Capturada em: {formatDateTimeString(signedPhotoAt)}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                  
                  <div className="text-center text-xs text-slate-400 font-mono pt-4">
                    <p>Audit ID: {data.id?.split('-')[0].toUpperCase()}</p>
                    {data.signed_at && <p>Formalizado em: {formatDateTimeString(data.signed_at)}</p>}
                  </div>
                </div>
              </div>
            ) : (
              // Signature capture area
              <div className="space-y-6">
                <div className="text-center">
                  <h3 className="font-bold text-lg text-slate-900">Área de Assinatura Eletrônica</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {displayBundle.hasPromissory
                      ? 'Tire ou confirme a foto do cliente, confirme sua ciência abaixo e assine uma única vez para validar o Termo de Garantia e a Nota Promissória.'
                      : 'Tire ou confirme a foto do cliente, preencha os campos abaixo e faça as respectivas assinaturas eletrônicas para validar o termo.'}
                  </p>
                </div>

                <div className="space-y-8 max-w-lg mx-auto">
                  {/* Foto do Cliente (Obrigatório) Section */}
                  <div className="bg-slate-50/50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
                    <h4 className="font-bold text-sm text-blue-800 border-b pb-2 uppercase tracking-wide flex items-center gap-2">
                      <Camera className="h-4 w-4 text-blue-700" />
                      1. Foto do Cliente Vinculada ao Cadastro (Obrigatório)
                    </h4>
                    <ClientPhotoCapture
                      variant="light"
                      required
                      value={clientPhoto}
                      capturedAt={clientPhotoCapturedAt}
                      isFromRegistration={photoFromRegistration}
                      onChange={(dataUrl, capturedAt) => {
                        setClientPhoto(dataUrl);
                        setClientPhotoCapturedAt(capturedAt);
                        setPhotoFromRegistration(false);
                      }}
                    />
                  </div>

                  {/* Comprador (Client) Section */}
                  <div className="bg-slate-50/50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
                    <h4 className="font-bold text-sm text-slate-900 border-b pb-2 uppercase tracking-wide text-blue-800">2. Assinatura do Comprador (Obrigatório)</h4>
                    
                    {/* Name field */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">Nome Completo do Comprador</label>
                      <input 
                        type="text" 
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Insira seu nome completo"
                        className="w-full bg-white border border-slate-300 text-slate-900 px-4 py-2.5 rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent transition-all"
                      />
                    </div>

                    {/* Signature Board canvas */}
                    <div className="space-y-1.5">
                      <div className="flex justify-between items-end">
                        <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">Desenhe sua Assinatura</label>
                        <button 
                          onClick={clearCanvas}
                          className="text-slate-500 hover:text-slate-800 text-xs font-semibold flex items-center gap-1 py-1 transition-colors"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Limpar
                        </button>
                      </div>

                      <div className="border-2 border-slate-300 rounded-xl overflow-hidden bg-slate-50 shadow-inner h-32 relative touch-none select-none" style={{ touchAction: 'none' }}>
                        <canvas 
                          ref={canvasRef}
                          style={{ touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
                          className="absolute inset-0 w-full h-full cursor-crosshair bg-transparent touch-none select-none"
                        />
                        {!hasDrawn && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-slate-400 text-xs select-none">
                            <PenTool className="h-4 w-4 mb-1 opacity-60" />
                            <span>Escreva a assinatura digital aqui</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Testemunha 1 Section */}
                  <div className="bg-slate-50/50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
                    <h4 className="font-bold text-sm text-slate-900 border-b pb-2 uppercase tracking-wide text-blue-800">3. Assinatura da Testemunha 1 (Opcional)</h4>
                    
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">Nome da Testemunha 1</label>
                        <input 
                          type="text" 
                          value={witness1Name}
                          onChange={(e) => setWitness1Name(e.target.value)}
                          placeholder="Nome completo"
                          className="w-full bg-white border border-slate-300 text-slate-900 px-4 py-2.5 rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent transition-all"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">CPF da Testemunha 1</label>
                        <input 
                          type="text" 
                          value={witness1Cpf}
                          onChange={(e) => setWitness1Cpf(e.target.value)}
                          placeholder="Apenas números ou CPF"
                          className="w-full bg-white border border-slate-300 text-slate-900 px-4 py-2.5 rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent transition-all"
                        />
                      </div>
                    </div>

                    {/* Witness 1 Signature Board canvas */}
                    <div className="space-y-1.5">
                      <div className="flex justify-between items-end">
                        <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">Desenhe a Assinatura (Testemunha 1)</label>
                        <button 
                          onClick={clearCanvasWitness1}
                          className="text-slate-500 hover:text-slate-800 text-xs font-semibold flex items-center gap-1 py-1 transition-colors"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Limpar
                        </button>
                      </div>

                      <div className="border-2 border-slate-300 rounded-xl overflow-hidden bg-slate-50 shadow-inner h-32 relative touch-none select-none" style={{ touchAction: 'none' }}>
                        <canvas 
                          ref={witness1CanvasRef}
                          style={{ touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
                          className="absolute inset-0 w-full h-full cursor-crosshair bg-transparent touch-none select-none"
                        />
                        {!hasDrawnWitness1 && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-slate-400 text-xs select-none">
                            <PenTool className="h-4 w-4 mb-1 opacity-60" />
                            <span>Escreva a assinatura digital aqui</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Testemunha 2 Section */}
                  <div className="bg-slate-50/50 p-5 rounded-2xl border border-slate-200/80 space-y-4">
                    <h4 className="font-bold text-sm text-slate-900 border-b pb-2 uppercase tracking-wide text-blue-800">4. Assinatura da Testemunha 2 (Opcional)</h4>
                    
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">Nome da Testemunha 2</label>
                        <input 
                          type="text" 
                          value={witness2Name}
                          onChange={(e) => setWitness2Name(e.target.value)}
                          placeholder="Nome completo"
                          className="w-full bg-white border border-slate-300 text-slate-900 px-4 py-2.5 rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent transition-all"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">CPF da Testemunha 2</label>
                        <input 
                          type="text" 
                          value={witness2Cpf}
                          onChange={(e) => setWitness2Cpf(e.target.value)}
                          placeholder="Apenas números ou CPF"
                          className="w-full bg-white border border-slate-300 text-slate-900 px-4 py-2.5 rounded-lg font-medium text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent transition-all"
                        />
                      </div>
                    </div>

                    {/* Witness 2 Signature Board canvas */}
                    <div className="space-y-1.5">
                      <div className="flex justify-between items-end">
                        <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block">Desenhe a Assinatura (Testemunha 2)</label>
                        <button 
                          onClick={clearCanvasWitness2}
                          className="text-slate-500 hover:text-slate-800 text-xs font-semibold flex items-center gap-1 py-1 transition-colors"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Limpar
                        </button>
                      </div>

                      <div className="border-2 border-slate-300 rounded-xl overflow-hidden bg-slate-50 shadow-inner h-32 relative touch-none select-none" style={{ touchAction: 'none' }}>
                        <canvas 
                          ref={witness2CanvasRef}
                          style={{ touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
                          className="absolute inset-0 w-full h-full cursor-crosshair bg-transparent touch-none select-none"
                        />
                        {!hasDrawnWitness2 && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-slate-400 text-xs select-none">
                            <PenTool className="h-4 w-4 mb-1 opacity-60" />
                            <span>Escreva a assinatura digital aqui</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Express Buyer Confirmation when Promissory Note exists */}
                  {displayBundle.hasPromissory && (
                    <div className="bg-amber-50/80 border-2 border-amber-300 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center gap-2 text-amber-900 font-bold text-xs uppercase tracking-wider">
                        <Lock className="h-4 w-4 text-amber-700 shrink-0" />
                        Confirmação Obrigatória — Termo de Garantia e Nota Promissória
                      </div>
                      <label className="flex items-start gap-3 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={expressConsentChecked}
                          onChange={(e) => setExpressConsentChecked(e.target.checked)}
                          className="mt-1 h-5 w-5 rounded border-amber-400 text-blue-600 focus:ring-blue-600 shrink-0 cursor-pointer"
                        />
                        <span className="text-xs text-slate-800 leading-relaxed text-justify font-medium">
                          “{EXPRESS_CONSENT_TEXT}”
                        </span>
                      </label>
                    </div>
                  )}

                  {/* Accept terms confirmation and button */}
                  <button 
                    onClick={handleSubmitSignature}
                    disabled={signing || !fullName.trim() || !clientPhoto || !hasDrawn || (displayBundle.hasPromissory && !expressConsentChecked)}
                    className="w-full min-h-[48px] bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 font-bold py-3 px-4 rounded-xl flex items-center justify-center gap-2 transition-all shadow-lg shadow-blue-600/15"
                  >
                    <Check className="h-5 w-5" />
                    {signing
                      ? 'Registrando...'
                      : displayBundle.hasPromissory
                        ? 'Confirmar e Assinar Termo + Nota Promissória'
                        : 'Confirmar e Assinar Termo'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer info */}
        <div className="text-center text-xs text-slate-400 space-y-1">
          <p>© {new Date().getFullYear()} GOD SHOP. Todos os direitos reservados.</p>
          <p className="font-mono">Chave de Assinatura: {id?.substring(0, 18).toUpperCase()}</p>
        </div>
      </div>
    </div>
  );
}
