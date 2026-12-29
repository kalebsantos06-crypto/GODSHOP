import React, { useState, useEffect, useRef, useMemo, Suspense, lazy } from 'react';
import { getBaseUrl, copyToClipboard, shareContent, getCurrentAppOrigin, isPrivateOrPreviewOrigin } from '../utils/url';
import { 
  generateRegistrationLink, 
  fetchPendingRemoteClients, 
  dismissPendingRemoteClients 
} from '../services/clientLinkService';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { db, checkD1CloudHealth } from '../services/db';
import { getRealtimeStatus } from '../services/realtime';
import { Plus, Trash2, Phone, Edit2, MessageCircle, Link as LinkIcon, Copy, Check, Mail, FileText, MapPin, Eye, Shield, Laptop, Calendar, User, Info, Smartphone, FileSpreadsheet, X, Sparkles, ZoomIn, ZoomOut, RotateCw, Printer, Download, CreditCard, ExternalLink, Lock, RefreshCw, Share2, Camera, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import ConfirmationModal from '../components/ui/ConfirmationModal';
import { WhatsAppStatusType } from '../lib/whatsappUtils';
import { useAuth } from '../types/AuthContext';
import { cn } from '../lib/utils';
import { soundService } from '../utils/sound';
import { notificationService } from '../services/notificationService';
import { cancelBillingNotificationsForClient } from '../services/notifications';
import { getNotificationConfig } from '../services/notificationPreferences';
import { buildBillingPortfolioReport, formatDueDateBR, getBillingConfig } from '../services/billingService';
import { formatBRL } from '../lib/formatCurrency';
import { InstallmentBillingCalculation } from '../types';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { buildSearchIndex, filterIndexedItems } from '../lib/searchIndex';

const WhatsAppStatusModal = lazy(() => import('../components/WhatsAppStatusModal'));
const BillingChargeModal = lazy(() => import('../components/BillingChargeModal'));
const ClientPhotoCapture = lazy(() => import('../components/ClientPhotoCapture'));

export default function Clients() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [isAdding, setIsAdding] = useState(false);
  const [editingClient, setEditingClient] = useState<any>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [generatedLinkUrl, setGeneratedLinkUrl] = useState('');
  const [isGeneratingLink, setIsGeneratingLink] = useState(false);
  const [isD1Online, setIsD1Online] = useState<boolean | null>(() => (getRealtimeStatus() ? true : null));

  // Registration confirmation modals state
  const [pendingConfirmAction, setPendingConfirmAction] = useState<{
    mode: 'create' | 'approve_remote';
    payload: any;
    remoteClient?: any;
    duplicateMatch?: any;
  } | null>(null);
  const [confirmedClientReceipt, setConfirmedClientReceipt] = useState<any | null>(null);

  // WhatsApp Status Modal States
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [statusClientData, setStatusClientData] = useState<{ name: string; phone: string; itemName?: string } | null>(null);
  const [statusDefaultType, setStatusDefaultType] = useState<WhatsAppStatusType>('registration');
  const [billingChargeModalOpen, setBillingChargeModalOpen] = useState(false);
  const [selectedBillingCalc, setSelectedBillingCalc] = useState<InstallmentBillingCalculation | null>(null);
  
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 250);
  const [visibleClientLimit, setVisibleClientLimit] = useState(36);
  const [selectedPreviewClient, setSelectedPreviewClient] = useState<any>(null);
  const [previewDocZoom, setPreviewDocZoom] = useState(100);
  const [previewDocRotation, setPreviewDocRotation] = useState(0);

  // States for enhanced registration (identical to remote client link)
  const [birthDate, setBirthDate] = useState('');
  const [documentUrl, setDocumentUrl] = useState('');
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [clientPhoto, setClientPhoto] = useState('');
  const [clientPhotoCapturedAt, setClientPhotoCapturedAt] = useState('');
  const [signatureData, setSignatureData] = useState('');
  const [hasSignature, setHasSignature] = useState(false);
  const [canvasDrawingActive, setCanvasDrawingActive] = useState(false);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Address states for identical registration form
  const [cep, setCep] = useState('');
  const [street, setStreet] = useState('');
  const [number, setNumber] = useState('');
  const [complement, setComplement] = useState('');
  const [neighborhood, setNeighborhood] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [loadingAddress, setLoadingAddress] = useState(false);

  // Controlled states for basic info to fix "reverting to old value" issues
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [clientCpf, setClientCpf] = useState('');
  const [clientEmail, setClientEmail] = useState('');

  // Synchronize state when adding/editing
  React.useEffect(() => {
    if (editingClient) {
      setClientName(editingClient.name || '');
      setClientPhone(editingClient.phone || '');
      setClientCpf(editingClient.cpf || '');
      setClientEmail(editingClient.email || '');
      setBirthDate(editingClient.birth_date || '');
      setDocumentUrl(editingClient.documento_url || '');
      setClientPhoto(editingClient.foto_cliente_url || '');
      setClientPhotoCapturedAt(editingClient.foto_cliente_capturada_em || '');
      setSignatureData(editingClient.assinatura_base64 || '');
      setHasSignature(!!editingClient.assinatura_base64);
      setDocumentFile(null);
      setCep(editingClient.cep || '');
      setStreet(editingClient.street || '');
      setNumber(editingClient.number || '');
      setComplement(editingClient.complement || '');
      setNeighborhood(editingClient.neighborhood || '');
      setCity(editingClient.city || '');
      setState(editingClient.state || '');
    } else {
      setClientName('');
      setClientPhone('');
      setClientCpf('');
      setClientEmail('');
      setBirthDate('');
      setDocumentUrl('');
      setClientPhoto('');
      setClientPhotoCapturedAt('');
      setSignatureData('');
      setHasSignature(false);
      setDocumentFile(null);
      setCep('');
      setStreet('');
      setNumber('');
      setComplement('');
      setNeighborhood('');
      setCity('');
      setState('');
    }
  }, [editingClient, isAdding]);

  // Reset zoom & rotation when changing client preview
  React.useEffect(() => {
    if (selectedPreviewClient) {
      setPreviewDocZoom(100);
      setPreviewDocRotation(0);
    }
  }, [selectedPreviewClient]);

  // Fetch address from CEP
  const handleCepBlur = async () => {
    const cleanCep = cep.replace(/\D/g, '');
    if (cleanCep.length !== 8) return;

    try {
      setLoadingAddress(true);
      const res = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
      const data = await res.json();
      if (data && !data.erro) {
        setStreet(data.logradouro || '');
        setNeighborhood(data.bairro || '');
        setCity(data.localidade || '');
        setState(data.uf || '');
        toast.success('Endereço preenchido automaticamente via CEP!');
      } else {
        toast.error('CEP não localizado.');
      }
    } catch (err) {
      console.error('Erro ao buscar CEP:', err);
      toast.error('Erro ao buscar CEP.');
    } finally {
      setLoadingAddress(false);
    }
  };

  // Copy client data as plain text
  const handleCopyClientData = (client: any) => {
    if (!client) return;
    const text = `--- FICHA CADASTRAL DO CLIENTE ---
Nome: ${client.name || 'Não informado'}
CPF: ${client.cpf || 'Não informado'}
Data de Nascimento: ${client.birth_date ? new Date(client.birth_date).toLocaleDateString('pt-BR') : 'Não informada'}
E-mail: ${client.email || 'Não informado'}
Telefone: ${client.phone || 'Não informado'}

--- ENDEREÇO ---
CEP: ${client.cep || 'Não informado'}
Rua: ${client.street || 'Não informada'}, Nº ${client.number || 'S/N'}
Bairro: ${client.neighborhood || 'Não informado'}
Complemento: ${client.complement || '-'}
Cidade: ${client.city || 'Não informada'} - ${client.state || 'UF'}
Endereço Completo: ${client.address || 'Não informado'}

--- SEGURANÇA E AUDITORIA (LGPD) ---
UUID de Segurança: ${client.security_uuid || 'Nenhum'}
IP de Registro: ${client.security_ip || '127.0.0.1'}
Navegador: ${client.security_browser || 'Não informado'}
SO: ${client.security_os || 'Não informado'}
Dispositivo: ${client.security_device || 'Não informado'}
Foto de Identificação: ${client.foto_cliente_url ? (client.foto_cliente_capturada_em ? `Registrada em ${new Date(client.foto_cliente_capturada_em).toLocaleString('pt-BR')}` : 'Vinculada ao cadastro') : 'Não registrada'}
Token de Cadastro: ${client.token_cadastro || 'Nenhum'}
`;
    navigator.clipboard.writeText(text);
    toast.success('Ficha cadastral copiada com sucesso!');
  };

  // Helper to download image files
  const handleDownloadFile = (urlOrBase64: string, defaultName: string) => {
    if (!urlOrBase64) return;
    try {
      const link = document.createElement('a');
      link.href = urlOrBase64;
      link.download = defaultName;
      document.body.appendChild(link);
      link.click();
      try {
        if (link && link.parentNode) {
          link.parentNode.removeChild(link);
        }
      } catch (e) {}
      toast.success('Download iniciado!');
    } catch (err) {
      console.error('Error downloading file:', err);
      toast.error('Erro ao realizar download do arquivo.');
    }
  };

  // File Upload Handlers
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!validTypes.includes(file.type)) {
      toast.error('Tipo de arquivo inválido. Use JPG, PNG ou WEBP.');
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      toast.error('Arquivo muito grande. Limite máximo é 5MB.');
      return;
    }

    setDocumentFile(file);
    const reader = new FileReader();
    reader.onloadend = () => {
      setDocumentUrl(reader.result as string);
      toast.success('Documento anexado com sucesso!');
    };
    reader.readAsDataURL(file);
  };

  const removeDocument = () => {
    setDocumentFile(null);
    setDocumentUrl('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    toast.success('Documento removido.');
  };

  // Canvas drawing coords & event binding to prevent mobile page scrolling
  const isDrawingRef = React.useRef(false);
  const lastCoordsRef = React.useRef({ x: 0, y: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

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
      setCanvasDrawingActive(true);

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.strokeStyle = '#D4AF37'; // God Shop Gold Color
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const coords = getCoords(e);
      lastCoordsRef.current = coords;
      ctx.beginPath();
      ctx.moveTo(coords.x, coords.y);
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (!isDrawingRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const coords = getCoords(e);
      ctx.lineTo(coords.x, coords.y);
      ctx.stroke();
      lastCoordsRef.current = coords;
      setHasSignature(true);
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (isDrawingRef.current) {
        isDrawingRef.current = false;
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch (_) {}
        setCanvasDrawingActive(false);
        setSignatureData(canvas.toDataURL());
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.touches.length === 0) return;
      isDrawingRef.current = true;
      setCanvasDrawingActive(true);

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.strokeStyle = '#D4AF37';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const coords = getCoords(e.touches[0]);
      lastCoordsRef.current = coords;
      ctx.beginPath();
      ctx.moveTo(coords.x, coords.y);
    };

    const handleTouchMove = (e: TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!isDrawingRef.current || e.touches.length === 0) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const coords = getCoords(e.touches[0]);
      ctx.lineTo(coords.x, coords.y);
      ctx.stroke();
      lastCoordsRef.current = coords;
      setHasSignature(true);
    };

    const handleTouchEnd = (e: TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (isDrawingRef.current) {
        isDrawingRef.current = false;
        setCanvasDrawingActive(false);
        setSignatureData(canvas.toDataURL());
      }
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
  }, [isAdding, editingClient]);

  const clearSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasSignature(false);
    setSignatureData('');
    toast.success('Assinatura limpa.');
  };

  // Fetch pending remote registrations (Works on Cloudflare Pages, APK, and Node)
  const { data: pendingRemote = [], refetch: refetchPending, isFetching: isFetchingPending } = useQuery({
    queryKey: ['pendingRemote', user?.id],
    queryFn: async () => {
      try {
        return await fetchPendingRemoteClients(user?.id);
      } catch (e) {
        console.warn('Could not fetch pending remote clients:', e);
        return [];
      }
    },
    enabled: true,
    refetchInterval: 20000,
    refetchIntervalInBackground: false,
  });

  // Track real-time Cloudflare D1 connection state cleanly
  useEffect(() => {
    let active = true;
    const verifyCloud = async () => {
      try {
        const health = await checkD1CloudHealth();
        if (active) setIsD1Online(health.ok);
      } catch {
        if (active) setIsD1Online(false);
      }
    };
    verifyCloud();

    const handleRealtimeStatus = (e: any) => {
      if (e?.detail && typeof e.detail.connected === 'boolean') {
        setIsD1Online(e.detail.connected);
      }
    };
    const handleCloudChange = () => {
      verifyCloud();
      queryClient.invalidateQueries({ queryKey: ['pendingRemote'] });
    };
    const handleSyncDone = () => {
      queryClient.invalidateQueries({ queryKey: ['pendingRemote'] });
    };

    window.addEventListener('supabase_realtime_status', handleRealtimeStatus);
    window.addEventListener('cloud_config_updated', handleCloudChange);
    window.addEventListener('supabase_realtime_change', handleSyncDone);
    return () => {
      active = false;
      window.removeEventListener('supabase_realtime_status', handleRealtimeStatus);
      window.removeEventListener('cloud_config_updated', handleCloudChange);
      window.removeEventListener('supabase_realtime_change', handleSyncDone);
    };
  }, [queryClient]);

  // Synchronize immediately when any remote client is dismissed locally or across tabs
  useEffect(() => {
    const handleDismissedEvent = (e: any) => {
      const dismissedIds: string[] = Array.isArray(e?.detail?.clientIds) ? e.detail.clientIds : [];
      if (dismissedIds.length > 0) {
        const dismissedSet = new Set(dismissedIds.map((v) => String(v || '').trim()).filter(Boolean));
        const filterOut = (old: any[] = []) =>
          Array.isArray(old)
            ? old.filter(
                (item: any) =>
                  !dismissedSet.has(String(item?.id || '').trim()) &&
                  !dismissedSet.has(String(item?.token_cadastro || '').trim()) &&
                  !dismissedSet.has(String(item?.token || '').trim())
              )
            : [];
        queryClient.setQueriesData({ queryKey: ['pendingRemote'] }, filterOut);
        queryClient.setQueriesData({ queryKey: ['externalRegistrations'] }, filterOut);
      }
      queryClient.invalidateQueries({ queryKey: ['pendingRemote'] });
    };
    window.addEventListener('remote_client_dismissed', handleDismissedEvent);
    return () => window.removeEventListener('remote_client_dismissed', handleDismissedEvent);
  }, [queryClient]);

  const approveRemoteMutation = useMutation({
    mutationFn: async (remoteClient: any) => {
      const { id: remoteId, created_at, ...cleanClient } = remoteClient;
      const tokensToDismiss = [remoteId];
      if (remoteClient.token_cadastro) tokensToDismiss.push(remoteClient.token_cadastro);
      if (remoteClient.token) tokensToDismiss.push(remoteClient.token);

      // 1. Immediately dismiss so it disappears persistently on all devices
      await dismissPendingRemoteClients(user?.id || 'admin', [remoteId], tokensToDismiss);

      // 2. Create the real client in the database
      let savedClient: any = cleanClient;
      try {
        const created = await db.clients.create(cleanClient);
        if (created) savedClient = created;
      } catch (createErr) {
        console.warn('Notice saving approved client to database:', createErr);
      }
      return savedClient;
    },
    onMutate: async (remoteClient: any) => {
      await queryClient.cancelQueries({ queryKey: ['pendingRemote'] });
      await queryClient.cancelQueries({ queryKey: ['externalRegistrations'] });
      const ids = new Set(
        [remoteClient?.id, remoteClient?.token_cadastro, remoteClient?.token]
          .map((v) => String(v || '').trim())
          .filter(Boolean)
      );
      const filterOut = (old: any[] = []) =>
        Array.isArray(old)
          ? old.filter(
              (item: any) =>
                !ids.has(String(item?.id || '').trim()) &&
                !ids.has(String(item?.token_cadastro || '').trim()) &&
                !ids.has(String(item?.token || '').trim())
            )
          : [];
      queryClient.setQueriesData({ queryKey: ['pendingRemote'] }, filterOut);
      queryClient.setQueriesData({ queryKey: ['externalRegistrations'] }, filterOut);
    },
    onSuccess: (savedClient, remoteClient) => {
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      refetchPending();
      const clientObj = savedClient || remoteClient;
      setPendingConfirmAction(null);
      setConfirmedClientReceipt(clientObj);

      try {
        if (clientObj?.id) {
          const localCreated: string[] = JSON.parse(sessionStorage.getItem('godshop_local_created_client_ids') || '[]');
          sessionStorage.setItem('godshop_local_created_client_ids', JSON.stringify([...localCreated, clientObj.id].slice(-100)));
        }
        const cfg = getNotificationConfig();
        if (cfg.soundEnabled) {
          soundService.playSuccessBeep();
        }
        notificationService.scheduleLocalNotification(
          'Cadastro de Cliente Confirmado!',
          `${clientObj?.name || 'Cliente'} foi homologado e salvo na carteira de clientes.`,
          {
            category: 'client',
            route: '/clients',
            clientName: clientObj?.name,
            clientPhone: clientObj?.phone,
            skipSound: true,
          }
        );
      } catch (e) {}
      toast.success('Cadastro remoto aprovado e confirmado!');
    },
    onError: (err) => {
      console.error(err);
      refetchPending();
      toast.error('Erro ao aprovar cliente remoto.');
    }
  });

  const rejectRemoteMutation = useMutation({
    mutationFn: async (remoteClientOrId: any) => {
      const remoteId = typeof remoteClientOrId === 'string' ? remoteClientOrId : remoteClientOrId?.id;
      const tokenCadastro = typeof remoteClientOrId === 'object' ? remoteClientOrId?.token_cadastro : undefined;
      const tokenVal = typeof remoteClientOrId === 'object' ? remoteClientOrId?.token : undefined;
      const tokensToDismiss = [remoteId, tokenCadastro, tokenVal].filter(Boolean) as string[];

      await dismissPendingRemoteClients(user?.id || 'admin', remoteId ? [remoteId] : [], tokensToDismiss);
    },
    onMutate: async (remoteClientOrId: any) => {
      await queryClient.cancelQueries({ queryKey: ['pendingRemote'] });
      await queryClient.cancelQueries({ queryKey: ['externalRegistrations'] });
      const ids = new Set(
        (typeof remoteClientOrId === 'string'
          ? [remoteClientOrId]
          : [remoteClientOrId?.id, remoteClientOrId?.token_cadastro, remoteClientOrId?.token]
        )
          .map((v) => String(v || '').trim())
          .filter(Boolean)
      );
      const filterOut = (old: any[] = []) =>
        Array.isArray(old)
          ? old.filter(
              (item: any) =>
                !ids.has(String(item?.id || '').trim()) &&
                !ids.has(String(item?.token_cadastro || '').trim()) &&
                !ids.has(String(item?.token || '').trim())
            )
          : [];
      queryClient.setQueriesData({ queryKey: ['pendingRemote'] }, filterOut);
      queryClient.setQueriesData({ queryKey: ['externalRegistrations'] }, filterOut);
    },
    onSuccess: () => {
      refetchPending();
      toast.success('Solicitação de cadastro removida.');
    },
    onError: (err) => {
      console.error(err);
      refetchPending();
      toast.error('Erro ao recusar cadastro.');
    }
  });

  const handleCopyLink = async () => {
    const effectiveUserId = user?.id || 'admin-godshop';
    setIsGeneratingLink(true);
    try {
      const result = await generateRegistrationLink(effectiveUserId);
      setGeneratedLinkUrl(result.link);
      setShowLinkModal(true);

      const copiedSuccess = await copyToClipboard(result.link);
      if (copiedSuccess) {
        setCopied(true);
        toast.success('Link único gerado e copiado! (Válido por 1 uso / 24h)');
        setTimeout(() => setCopied(false), 3000);
      } else {
        toast.info('Link gerado! Você pode copiá-lo ou compartilhá-lo abaixo.');
      }
    } catch (err: any) {
      console.error('Erro ao gerar link de cadastro:', err);
      toast.error(err?.message || 'Erro ao gerar link de cadastro.');
    } finally {
      setIsGeneratingLink(false);
    }
  };
  
  const { data: clients = [], isLoading } = useQuery({
    queryKey: ['clients'],
    queryFn: () => db.clients.list(),
  });

  const indexedClients = useMemo(
    () =>
      buildSearchIndex(
        clients,
        (c) => [c.name, c.email, c.city, c.neighborhood],
        (c) => [c.phone, c.cpf]
      ),
    [clients]
  );

  const filteredClients = useMemo(
    () => filterIndexedItems(indexedClients, debouncedSearchTerm),
    [indexedClients, debouncedSearchTerm]
  );

  useEffect(() => {
    setVisibleClientLimit(36);
  }, [debouncedSearchTerm]);

  const visibleClients = useMemo(
    () => filteredClients.slice(0, visibleClientLimit),
    [filteredClients, visibleClientLimit]
  );

  const { data: sales = [] } = useQuery({
    queryKey: ['sales'],
    queryFn: () => db.sales.list(),
  });

  const { data: iphones = [] } = useQuery({
    queryKey: ['iphones'],
    queryFn: () => db.iphones.list(),
  });

  const { data: consoles = [] } = useQuery({
    queryKey: ['consoles'],
    queryFn: () => db.consoles.list(),
  });

  const { data: products = [] } = useQuery({
    queryKey: ['products'],
    queryFn: () => db.products.list(),
  });

  const { data: collectionSnapshots = [] } = useQuery({
    queryKey: ['collection_snapshots'],
    queryFn: () => db.collection_snapshots.list(),
  });

  const [billingConfig, setBillingConfig] = useState(() => getBillingConfig());
  useEffect(() => {
    const refreshBilling = () => setBillingConfig(getBillingConfig());
    window.addEventListener('billing_config_updated', refreshBilling);
    window.addEventListener('settings_updated', refreshBilling);
    return () => {
      window.removeEventListener('billing_config_updated', refreshBilling);
      window.removeEventListener('settings_updated', refreshBilling);
    };
  }, []);

  const billingPortfolio = useMemo(
    () =>
      buildBillingPortfolioReport(
        sales,
        clients,
        iphones,
        consoles,
        products,
        billingConfig,
        collectionSnapshots
      ),
    [sales, clients, iphones, consoles, products, billingConfig, collectionSnapshots]
  );

  const { salesCountByClientId, salesTotalByClientId } = useMemo(() => {
    const counts = new Map<string, number>();
    const totals = new Map<string, number>();
    for (const s of sales) {
      if (s?.client_id) {
        counts.set(s.client_id, (counts.get(s.client_id) || 0) + 1);
        totals.set(s.client_id, (totals.get(s.client_id) || 0) + (Number(s.sell_price) || 0));
      }
    }
    return { salesCountByClientId: counts, salesTotalByClientId: totals };
  }, [sales]);

  const overdueByClientKey = useMemo(() => {
    const byId = new Map<string, InstallmentBillingCalculation[]>();
    const byName = new Map<string, InstallmentBillingCalculation[]>();
    for (const item of billingPortfolio.overdueInstallments) {
      if (item.clientId) {
        const list = byId.get(item.clientId) || [];
        list.push(item);
        byId.set(item.clientId, list);
      }
      const normName = item.clientName?.trim().toLowerCase();
      if (normName) {
        const list = byName.get(normName) || [];
        list.push(item);
        byName.set(normName, list);
      }
    }
    return { byId, byName };
  }, [billingPortfolio.overdueInstallments]);

  const addMutation = useMutation({
    mutationFn: (newClient: any) => db.clients.create(newClient),
    onSuccess: (createdClient, variables) => {
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      setIsAdding(false);
      setPendingConfirmAction(null);
      setConfirmedClientReceipt(createdClient || variables);
      try {
        if (createdClient?.id) {
          const localCreated: string[] = JSON.parse(sessionStorage.getItem('godshop_local_created_client_ids') || '[]');
          sessionStorage.setItem('godshop_local_created_client_ids', JSON.stringify([...localCreated, createdClient.id].slice(-100)));
        }
        const cfg = getNotificationConfig();
        if (cfg.soundEnabled) {
          soundService.playSuccessBeep();
        }
        notificationService.scheduleLocalNotification(
          'Cadastro de Cliente Confirmado!',
          `O cliente ${variables.name || 'Cliente'} foi cadastrado com sucesso no GODSHOP.`,
          {
            category: 'client',
            route: '/clients',
            clientName: variables.name,
            clientPhone: variables.phone,
            skipSound: true,
          }
        );
      } catch (e) {}
      toast.success('Cadastro do cliente confirmado com sucesso!');
    },
    onError: (error) => {
      console.error('Erro ao adicionar cliente:', error);
      toast.error('Erro ao adicionar cliente.');
    }
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string, data: any }) => db.clients.update(id, data),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      setEditingClient(null);
      try {
        const cfg = getNotificationConfig();
        if (cfg.soundEnabled) {
          soundService.playSuccessBeep();
        }
        notificationService.scheduleLocalNotification(
          'Cliente Atualizado!',
          `O cadastro de ${variables.data?.name || 'Cliente'} foi atualizado.`,
          {
            category: 'client',
            route: '/clients',
            clientName: variables.data?.name,
            clientPhone: variables.data?.phone,
            skipSound: true,
          }
        );
      } catch (e) {}
      toast.success('Cliente atualizado com sucesso!');
    },
    onError: (error) => {
      console.error('Erro ao atualizar cliente:', error);
      toast.error('Erro ao atualizar cliente.');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const target = (clients || []).find((c: any) => c?.id === id);
      const cachedSales = (queryClient.getQueryData(['sales']) as any[] | undefined) || [];
      const clientSaleIds = cachedSales
        .filter((s: any) => s?.id && (s.client_id === id || s.client?.id === id))
        .map((s: any) => String(s.id));
      await cancelBillingNotificationsForClient(id, target?.name, clientSaleIds).catch(() => {});
      return db.clients.delete(id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      queryClient.invalidateQueries({ queryKey: ['sales'] });
      queryClient.invalidateQueries({ queryKey: ['collection_snapshots'] });
      queryClient.invalidateQueries({ queryKey: ['collection_history'] });
      toast.success('Cliente removido!');
    }
  });

  const findDuplicateClient = (phoneVal?: string, cpfVal?: string) => {
    const cleanPhone = (phoneVal || '').replace(/\D/g, '');
    const cleanCpf = (cpfVal || '').replace(/\D/g, '');
    if (!cleanPhone && !cleanCpf) return null;
    return clients.find((c: any) => {
      const cPhone = (c.phone || '').replace(/\D/g, '');
      const cCpf = (c.cpf || '').replace(/\D/g, '');
      return (cleanCpf && cCpf && cleanCpf === cCpf) || (cleanPhone && cPhone && cleanPhone === cPhone);
    }) || null;
  };

  const openRemoteApprovalConfirm = (remoteClient: any) => {
    const { id: remoteId, created_at, ...cleanClient } = remoteClient;
    const duplicateMatch = findDuplicateClient(remoteClient?.phone, remoteClient?.cpf);
    setPendingConfirmAction({
      mode: 'approve_remote',
      payload: cleanClient,
      remoteClient,
      duplicateMatch,
    });
  };

  const handleAdd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!clientName.trim() || !clientPhone.trim()) {
      toast.error('Informe pelo menos o nome completo e o WhatsApp do cliente.');
      return;
    }

    const addressParts = [];
    if (street) addressParts.push(street);
    if (number) addressParts.push(number);
    if (neighborhood) addressParts.push(neighborhood);
    if (complement) addressParts.push(complement);

    const data = {
      name: clientName.trim(),
      phone: clientPhone.trim(),
      cpf: clientCpf || undefined,
      email: clientEmail || undefined,
      birth_date: birthDate || undefined,
      cep: cep || undefined,
      street: street || undefined,
      number: number || undefined,
      neighborhood: neighborhood || undefined,
      complement: complement || undefined,
      city: city || undefined,
      state: state || undefined,
      address: addressParts.join(', ') || undefined,
      documento_url: documentUrl || undefined,
      foto_cliente_url: clientPhoto || undefined,
      foto_cliente_capturada_em: clientPhoto ? (clientPhotoCapturedAt || new Date().toISOString()) : undefined,
      assinatura_base64: signatureData || undefined,
    };

    const duplicateMatch = findDuplicateClient(data.phone, data.cpf);
    setPendingConfirmAction({
      mode: 'create',
      payload: data,
      duplicateMatch,
    });
  };

  const handleUpdate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingClient) return;
    
    const addressParts = [];
    if (street) addressParts.push(street);
    if (number) addressParts.push(number);
    if (neighborhood) addressParts.push(neighborhood);
    if (complement) addressParts.push(complement);
    
    const data = {
      name: clientName,
      phone: clientPhone,
      cpf: clientCpf || undefined,
      email: clientEmail || undefined,
      birth_date: birthDate || undefined,
      cep: cep || undefined,
      street: street || undefined,
      number: number || undefined,
      neighborhood: neighborhood || undefined,
      complement: complement || undefined,
      city: city || undefined,
      state: state || undefined,
      address: addressParts.join(', ') || undefined,
      documento_url: documentUrl || undefined,
      foto_cliente_url: clientPhoto || undefined,
      foto_cliente_capturada_em: clientPhoto ? (clientPhotoCapturedAt || new Date().toISOString()) : undefined,
      assinatura_base64: signatureData || undefined,
    };
    updateMutation.mutate({
      id: editingClient.id,
      data
    });
  };

  if (isLoading) return <div>Carregando...</div>;

  return (
    <div className="space-y-6 print:hidden">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Clientes</h1>
          <p className="text-muted-foreground text-sm mt-1">Gerencie sua carteira de clientes</p>
        </div>
        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          <button
            onClick={handleCopyLink}
            disabled={isGeneratingLink}
            className="flex-1 sm:flex-none border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-500 px-4 py-2 rounded-md flex items-center justify-center gap-2 text-sm font-medium transition-colors cursor-pointer"
          >
            {isGeneratingLink ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin text-emerald-400" />
                Gerando Link...
              </>
            ) : copied ? (
              <>
                <Check className="h-4 w-4 text-emerald-500" />
                Link Copiado!
              </>
            ) : (
              <>
                <LinkIcon className="h-4 w-4" />
                Gerar Link de Cadastro
                {pendingRemote.length > 0 && (
                  <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] font-extrabold bg-emerald-500 text-black">
                    {pendingRemote.length}
                  </span>
                )}
              </>
            )}
          </button>
          
          <button 
            onClick={() => {
              setIsAdding(!isAdding);
              setEditingClient(null);
            }}
            className="flex-1 sm:flex-none bg-primary text-primary-foreground px-4 py-2 rounded-md flex items-center justify-center gap-2 text-sm font-medium hover:bg-primary/90 transition-colors cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Novo Cliente
          </button>
        </div>
      </div>

      {/* Modal para Visualizar / Copiar e Enviar Link de Cadastro Externo */}
      {showLinkModal && (
        <div 
          onClick={() => setShowLinkModal(false)}
          className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto animate-in fade-in duration-150"
        >
          <div 
            onClick={(e) => e.stopPropagation()}
            className="bg-card border border-border w-full max-w-lg rounded-2xl p-5 sm:p-6 shadow-2xl space-y-4 my-auto max-h-[90vh] overflow-y-auto custom-scrollbar animate-in zoom-in-95 duration-150"
          >
            <div className="flex items-center justify-between border-b border-border/50 pb-3">
              <h3 className="font-bold text-base flex items-center gap-2 text-foreground">
                <LinkIcon className="h-5 w-5 text-emerald-400" />
                Link Único de Cadastro de Cliente
              </h3>
              <button
                type="button"
                onClick={() => setShowLinkModal(false)}
                className="text-muted-foreground hover:text-foreground text-sm font-bold p-1 rounded-lg hover:bg-muted transition cursor-pointer"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              Envie este link seguro para o cliente preencher os dados e assinar digitalmente. O cadastro aparecerá diretamente no seu aplicativo e painel assim que enviado:
            </p>

            <div className="p-3 rounded-xl bg-background border border-input font-mono text-xs break-all text-emerald-400 select-all shadow-inner">
              {generatedLinkUrl}
            </div>

            {(() => {
              const previewOrigin = getCurrentAppOrigin();
              const publicOrigin = getBaseUrl();
              const activeOrigin = generatedLinkUrl.split('/#')[0] || publicOrigin;
              const hashRoute = generatedLinkUrl.includes('/#') ? `#${generatedLinkUrl.split('/#')[1]}` : '';
              const showOriginToggle = isPrivateOrPreviewOrigin(previewOrigin) && previewOrigin !== publicOrigin;

              return (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={async () => {
                        const success = await copyToClipboard(generatedLinkUrl);
                        if (success) {
                          setCopied(true);
                          toast.success('Link copiado com sucesso!');
                          setTimeout(() => setCopied(false), 2500);
                        }
                      }}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer shadow-md active:scale-95"
                    >
                      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      {copied ? 'Copiado!' : 'Copiar'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const message = `Olá! Por favor, acesse o link seguro abaixo para realizar o seu cadastro na GODSHOP:\n\n${generatedLinkUrl}`;
                        const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(message)}`;
                        window.open(waUrl, '_blank');
                      }}
                      className="bg-[#25D366] hover:bg-[#20ba59] text-black font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer shadow-md active:scale-95"
                    >
                      <MessageCircle className="h-4 w-4" />
                      WhatsApp
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        const shared = await shareContent({
                          title: 'Cadastro de Cliente - GODSHOP',
                          text: 'Olá! Acesse o link seguro abaixo para realizar o seu cadastro na GODSHOP:\n' + generatedLinkUrl,
                          url: generatedLinkUrl,
                          dialogTitle: 'Compartilhar Link de Cadastro'
                        });
                        if (shared) {
                          toast.success('Menu de compartilhamento aberto!');
                        }
                      }}
                      className="bg-muted hover:bg-muted/80 text-foreground font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-95"
                    >
                      <Share2 className="h-4 w-4" />
                      Enviar
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (hashRoute) {
                          setShowLinkModal(false);
                          window.location.hash = hashRoute;
                        }
                      }}
                      className="bg-primary/15 hover:bg-primary/25 text-primary border border-primary/30 font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-95"
                    >
                      <ExternalLink className="h-4 w-4" />
                      Abrir Tela
                    </button>
                  </div>

                  {showOriginToggle && (
                    <div className="p-2.5 rounded-xl bg-muted/30 border border-border/50 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="text-muted-foreground font-medium">Destino do link:</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (hashRoute) setGeneratedLinkUrl(`${publicOrigin}/${hashRoute}`);
                            }}
                            className={cn(
                              "px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer",
                              activeOrigin === publicOrigin
                                ? "bg-emerald-600 text-white"
                                : "bg-background text-muted-foreground hover:text-foreground border border-border"
                            )}
                          >
                            Link Público ({publicOrigin.replace('https://', '')})
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (hashRoute) setGeneratedLinkUrl(`${previewOrigin}/${hashRoute}`);
                            }}
                            className={cn(
                              "px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer",
                              activeOrigin === previewOrigin
                                ? "bg-amber-600 text-white"
                                : "bg-background text-muted-foreground hover:text-foreground border border-border"
                            )}
                          >
                            Apenas Este Navegador
                          </button>
                        </div>
                      </div>
                      <p className="text-[10px] text-muted-foreground leading-relaxed">
                        Links do AI Studio (<code className="text-amber-300">ais-dev / ais-pre</code>) dão <strong>Page not found</strong> em outros celulares. Use o <strong className="text-foreground">Link Público</strong> para enviar no celular/WhatsApp, e clique em <strong className="text-foreground">Abrir Tela</strong> acima para testar a nova tela de boas-vindas aqui mesmo antes de publicar no Cloudflare.
                      </p>
                    </div>
                  )}

                  <div className="p-2.5 rounded-lg bg-muted/20 border border-border/40 text-[11px] text-muted-foreground flex items-center justify-between gap-2">
                    <span className="truncate">Domínio: <strong className="text-foreground">{activeOrigin}</strong></span>
                    <a href="#/settings?tab=backup" className="text-emerald-400 font-semibold hover:underline shrink-0">
                      Alterar em Configurações
                    </a>
                  </div>
                </>
              );
            })()}

            <div className="flex items-center justify-between pt-2 border-t border-border/50 text-[11px] text-muted-foreground">
              <span>Válido por 1 uso / 24 horas</span>
              <button
                type="button"
                onClick={() => setShowLinkModal(false)}
                className="text-xs font-semibold text-foreground hover:underline cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Aviso de Modo Local apenas quando o Cloudflare D1 estiver realmente desconectado */}
      {isD1Online === false && (
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-amber-300">
          <div className="flex items-center gap-2.5">
            <Info className="h-5 w-5 text-amber-400 shrink-0" />
            <div>
              <p className="font-bold text-amber-400">Aplicativo em Modo Local / Nuvem D1 Desconectada</p>
              <p className="text-muted-foreground text-[11px] mt-0.5">
                Para que os cadastros preenchidos pelos seus clientes no Cloudflare apareçam automaticamente em tempo real, conecte o servidor Cloudflare D1 em <strong>Configurações &gt; Backup &amp; Nuvem</strong>.
              </p>
            </div>
          </div>
          <a
            href="#/settings?tab=backup"
            className="whitespace-nowrap px-3 py-1.5 rounded-lg bg-amber-500 text-black font-bold text-[11px] hover:bg-amber-400 transition"
          >
            Conectar Nuvem
          </a>
        </div>
      )}

      {/* Seção de Solicitações de Cadastro Remoto */}
      {pendingRemote.length > 0 && (
        <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-5 shadow-sm space-y-4 animate-fade-in">
          <div className="flex justify-between items-center">
            <h2 className="text-sm font-semibold text-emerald-500 flex items-center gap-2">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              Solicitações de Cadastro Remoto ({pendingRemote.length})
            </h2>
            <div className="flex items-center gap-2">
              <button
                onClick={() => refetchPending()}
                title="Atualizar solicitações pendentes"
                className="p-1 rounded-md text-emerald-400 hover:bg-emerald-500/10 transition cursor-pointer"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", isFetchingPending && "animate-spin")} />
              </button>
              <span className="text-xs text-emerald-500 opacity-80">Recebidos via link externo</span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {pendingRemote.map((remoteClient: any) => (
              <div key={remoteClient.id} className="bg-card border rounded-lg p-4 space-y-3 shadow-sm flex flex-col justify-between">
                <div className="flex items-start gap-3">
                  {remoteClient.foto_cliente_url ? (
                    <img
                      src={remoteClient.foto_cliente_url}
                      alt={remoteClient.name}
                      className="h-12 w-12 rounded-xl object-cover border border-[#D4AF37]/40 shrink-0"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <h4 className="font-semibold text-sm truncate">{remoteClient.name}</h4>
                    <p className="text-xs text-muted-foreground flex items-center gap-1 mt-1">
                      <Phone className="h-3 w-3 shrink-0" />
                      {remoteClient.phone}
                    </p>
                    {remoteClient.email && (
                      <p className="text-xs text-muted-foreground truncate flex items-center gap-1 mt-0.5">
                        <Mail className="h-3 w-3 shrink-0" />
                        {remoteClient.email}
                      </p>
                    )}
                    {remoteClient.cpf && (
                      <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                        <FileText className="h-3 w-3 shrink-0" />
                        CPF: {remoteClient.cpf}
                      </p>
                    )}
                    {remoteClient.address && (
                      <p className="text-xs text-muted-foreground line-clamp-1 flex items-center gap-1 mt-0.5" title={remoteClient.address}>
                        <MapPin className="h-3 w-3 shrink-0" />
                        {remoteClient.address}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex gap-1.5 pt-2 border-t border-white/5">
                  <button
                    onClick={() => setSelectedPreviewClient(remoteClient)}
                    className="bg-primary/10 hover:bg-primary/20 text-primary p-1 px-2.5 rounded-md text-xs font-semibold transition flex items-center justify-center gap-1 cursor-pointer"
                    title="Pré-visualizar Cadastro Completo"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Ver
                  </button>
                  <button
                    onClick={() => rejectRemoteMutation.mutate(remoteClient)}
                    disabled={rejectRemoteMutation.isPending || approveRemoteMutation.isPending}
                    className="flex-1 bg-muted hover:bg-muted/80 text-muted-foreground py-1.5 px-2 rounded-md text-xs font-semibold transition cursor-pointer text-center disabled:opacity-50"
                  >
                    Recusar
                  </button>
                  <button
                    onClick={() => openRemoteApprovalConfirm(remoteClient)}
                    disabled={rejectRemoteMutation.isPending || approveRemoteMutation.isPending}
                    className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white py-1.5 px-2 rounded-md text-xs font-semibold transition flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Confirmar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="relative">
        <input
          type="text"
          placeholder="Buscar por nome, telefone ou CPF..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="w-full p-3 pl-10 border rounded-xl bg-card shadow-sm focus:ring-2 focus:ring-primary/20 outline-none transition-all"
        />
        <div className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        </div>
      </div>

      {(isAdding || editingClient) && (
        <div className="bg-card border border-white/10 rounded-2xl p-6 sm:p-8 shadow-xl space-y-6">
          <div className="flex items-center justify-between border-b border-white/5 pb-4">
            <div>
              <h2 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-[#D4AF37] animate-pulse" />
                {editingClient ? 'Editar Cliente Homologado' : 'Homologar Novo Cliente'}
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                {editingClient ? 'Atualize as informações completas do cadastro' : 'Insira as informações de cadastro e capture a assinatura'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => { setIsAdding(false); setEditingClient(null); }}
              className="text-muted-foreground hover:text-foreground p-1 hover:bg-muted rounded-full transition"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <form 
            key={editingClient?.id || 'new'}
            onSubmit={editingClient ? handleUpdate : handleAdd} 
            className="space-y-8"
          >
            {/* Seção 1: Dados Pessoais */}
            <div className="space-y-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5 border-b border-white/5 pb-2">
                <User className="h-4 w-4" />
                1. Informações Pessoais
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1.5 md:col-span-2">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Nome Completo</label>
                  <input 
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    required 
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: João da Silva" 
                  />
                </div>
                
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">WhatsApp / Celular</label>
                  <input 
                    value={clientPhone}
                    onChange={(e) => setClientPhone(e.target.value)}
                    required 
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: (11) 99999-9999" 
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">CPF</label>
                  <input 
                    value={clientCpf}
                    onChange={(e) => setClientCpf(e.target.value)}
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: 000.000.000-00" 
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Data de Nascimento</label>
                  <input 
                    type="date"
                    value={birthDate} 
                    onChange={(e) => setBirthDate(e.target.value)}
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">E-mail</label>
                  <input 
                    value={clientEmail}
                    onChange={(e) => setClientEmail(e.target.value)}
                    type="email" 
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: joao@email.com" 
                  />
                </div>
              </div>
            </div>

            {/* Seção 2: Endereço Residencial */}
            <div className="space-y-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5 border-b border-white/5 pb-2">
                <MapPin className="h-4 w-4" />
                2. Endereço Residencial
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-4">
                <div className="sm:col-span-2 space-y-1.5 relative">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">CEP</label>
                  <div className="relative">
                    <input 
                      value={cep} 
                      onChange={(e) => setCep(e.target.value)}
                      onBlur={handleCepBlur}
                      className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                      placeholder="00000-000" 
                    />
                    {loadingAddress && (
                      <div className="absolute right-3 top-1/2 -translate-y-1/2">
                        <span className="block h-4 w-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                      </div>
                    )}
                  </div>
                </div>

                <div className="sm:col-span-4 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Rua / Logradouro</label>
                  <input 
                    value={street} 
                    onChange={(e) => setStreet(e.target.value)}
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: Av. Paulista" 
                  />
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Número</label>
                  <input 
                    value={number} 
                    onChange={(e) => setNumber(e.target.value)}
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: 123" 
                  />
                </div>

                <div className="sm:col-span-4 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Complemento</label>
                  <input 
                    value={complement} 
                    onChange={(e) => setComplement(e.target.value)}
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: Bloco B, Apto 42" 
                  />
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Bairro</label>
                  <input 
                    value={neighborhood} 
                    onChange={(e) => setNeighborhood(e.target.value)}
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: Jardins" 
                  />
                </div>

                <div className="sm:col-span-3 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">Cidade</label>
                  <input 
                    value={city} 
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition" 
                    placeholder="Ex: São Paulo" 
                  />
                </div>

                <div className="sm:col-span-1 space-y-1.5">
                  <label className="text-xs font-semibold text-muted-foreground uppercase">UF</label>
                  <input 
                    value={state} 
                    onChange={(e) => setState(e.target.value)}
                    maxLength={2}
                    className="w-full p-2.5 bg-background border border-white/10 rounded-xl focus:ring-2 focus:ring-[#D4AF37]/30 focus:border-[#D4AF37] outline-none text-sm transition text-center uppercase" 
                    placeholder="SP" 
                  />
                </div>
              </div>
            </div>

            {/* Seção 3: Foto do Cliente, Documento & Assinatura Digital */}
            <div className="pt-4 border-t border-white/5 space-y-6">
              <Suspense fallback={<div className="h-24 rounded-xl bg-muted/20 animate-pulse" />}>
                <ClientPhotoCapture
                  variant="dark"
                  value={clientPhoto}
                  capturedAt={clientPhotoCapturedAt}
                  onChange={(dataUrl, ts) => {
                    setClientPhoto(dataUrl);
                    setClientPhotoCapturedAt(ts || '');
                  }}
                  title="Foto de Identificação do Cliente"
                  helperText="Capture ou anexe a foto do cliente para vincular ao cadastro (utilizada para confirmação de identidade e eventual acionamento de autoridades, se necessário)."
                />
              </Suspense>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Upload do Documento */}
              <div className="space-y-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                  <FileText className="h-4 w-4" />
                  Foto do Documento (RG/CNH)
                </h3>
                <div className="border-2 border-dashed border-white/10 rounded-2xl p-6 bg-muted/20 flex flex-col items-center justify-center min-h-[220px] text-center space-y-3 relative group transition hover:border-[#D4AF37]/30">
                  {documentUrl ? (
                    <div className="w-full space-y-3 flex flex-col items-center">
                      <div className="h-[120px] bg-black/40 rounded-lg overflow-hidden flex items-center justify-center border border-white/5 relative p-1">
                        <img src={documentUrl} alt="Documento do cliente" className="max-h-full max-w-full object-contain" />
                      </div>
                      <button 
                        type="button" 
                        onClick={removeDocument}
                        className="text-xs text-red-400 hover:text-red-300 font-bold bg-red-500/10 hover:bg-red-500/20 px-3 py-1.5 rounded-xl transition cursor-pointer flex items-center gap-1.5"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remover Documento
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center space-y-2">
                      <div className="p-3 bg-[#D4AF37]/10 text-[#D4AF37] rounded-full">
                        <FileText className="h-6 w-6" />
                      </div>
                      <div>
                        <p className="text-xs font-bold text-foreground">Anexar foto do documento do cliente</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">Suporta formatos JPG, PNG ou WEBP (Max: 5MB)</p>
                      </div>
                      <button 
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="bg-primary/20 hover:bg-primary/30 text-primary px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition cursor-pointer"
                      >
                        Selecionar Arquivo
                      </button>
                      <input 
                        ref={fileInputRef}
                        type="file" 
                        accept="image/*" 
                        onChange={handleFileChange} 
                        className="hidden" 
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Desenhar Assinatura */}
              <div className="space-y-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                  <Check className="h-4 w-4" />
                  Assinatura Digitalizada
                </h3>
                
                <div className="border border-white/10 rounded-2xl p-4 bg-muted/20 flex flex-col space-y-3 min-h-[220px] justify-between">
                  <div className="relative">
                    {signatureData && !canvasDrawingActive ? (
                      <div className="w-full h-[150px] bg-white rounded-lg flex items-center justify-center p-2 relative">
                        <img src={signatureData} alt="Assinatura atual" className="max-h-full max-w-full object-contain" />
                        <div className="absolute top-1.5 right-1.5 bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 rounded-md p-0.5 px-1.5 text-[8px] font-black uppercase tracking-widest flex items-center gap-1">
                          <span className="h-1.5 w-1.5 bg-emerald-500 rounded-full animate-pulse" />
                          Gravada
                        </div>
                      </div>
                    ) : (
                      <div className="relative w-full h-[150px] bg-white rounded-lg border border-white/10 overflow-hidden touch-none select-none" style={{ touchAction: 'none' }}>
                        <canvas
                          ref={canvasRef}
                          width={400}
                          height={150}
                          style={{ touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
                          className="w-full h-full cursor-crosshair touch-none select-none bg-white"
                        />
                        {!hasSignature && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-slate-400 p-4 text-center">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Assine dentro deste campo</span>
                            <span className="text-[9px] text-slate-400 mt-0.5">Use o mouse ou a tela de toque</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-[10px] text-muted-foreground leading-tight">
                      A assinatura será vinculada à ficha cadastral do cliente.
                    </span>
                    <button 
                      type="button" 
                      onClick={clearSignature}
                      className="text-xs text-muted-foreground hover:text-foreground font-bold px-3 py-1.5 bg-background border border-white/5 hover:border-white/10 rounded-xl transition cursor-pointer"
                    >
                      Limpar Campo
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Ações de Envio */}
            <div className="flex justify-end gap-2 pt-6 border-t border-white/5">
              <button 
                type="button" 
                onClick={() => { setIsAdding(false); setEditingClient(null); }} 
                className="bg-muted hover:bg-muted/80 text-muted-foreground px-6 py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider transition cursor-pointer"
              >
                Cancelar
              </button>
              <button 
                type="submit" 
                className="bg-primary hover:bg-primary/90 text-primary-foreground px-6 py-2.5 rounded-xl font-black text-xs uppercase tracking-widest shadow-md transition cursor-pointer flex items-center gap-1.5"
              >
                <Check className="h-4 w-4" />
                {editingClient ? 'Atualizar Ficha' : 'Homologar Cliente'}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {visibleClients.map(client => {
          const clientSalesCount = salesCountByClientId.get(client.id) || 0;
          const byIdList = overdueByClientKey.byId.get(client.id);
          const byNameList = client.name ? overdueByClientKey.byName.get(client.name.trim().toLowerCase()) : undefined;
          const clientOverdueItems = byIdList && byIdList.length > 0 ? byIdList : (byNameList || []);
          const primaryOverdue = clientOverdueItems[0];
          const clientOverdueTotal = clientOverdueItems.reduce((acc, it) => acc + it.updatedTotal, 0);
          return (
            <div key={client.id} className={cn(
              "perf-list-item bg-card border rounded-xl p-6 shadow-sm flex flex-col",
              clientOverdueItems.length > 0 ? "border-red-500/40" : ""
            )}>
              <div className="flex justify-between items-start mb-4 gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  {client.foto_cliente_url ? (
                    <img
                      src={client.foto_cliente_url}
                      alt={client.name}
                      loading="lazy"
                      className="h-10 w-10 rounded-xl object-cover border border-[#D4AF37]/40 shrink-0"
                    />
                  ) : null}
                  <h3 className="font-semibold text-lg truncate">{client.name}</h3>
                </div>
                <div className="flex gap-1">
                  <button 
                    onClick={() => setSelectedPreviewClient(client)}
                    className="text-primary hover:bg-primary/10 p-1.5 rounded-md transition-colors"
                    title="Visualizar Ficha Completa"
                  >
                    <Eye className="h-4 w-4" />
                  </button>
                  <button 
                    onClick={() => {
                      setEditingClient(client);
                      setIsAdding(false);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="text-muted-foreground hover:bg-muted p-1.5 rounded-md transition-colors"
                  >
                    <Edit2 className="h-4 w-4" />
                  </button>
                  <button 
                    onClick={() => setDeleteId(client.id)}
                    className="text-destructive hover:bg-destructive/10 p-1.5 rounded-md transition-colors"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="flex flex-col gap-2 text-muted-foreground mb-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Phone className="h-4 w-4 shrink-0" />
                    <span className="text-sm truncate">{client.phone}</span>
                  </div>
                  <button 
                    onClick={() => {
                      setStatusClientData({
                        name: client.name,
                        phone: client.phone
                      });
                      setStatusDefaultType('registration');
                      setStatusModalOpen(true);
                    }}
                    className="bg-emerald-600 text-white px-3 py-1.5 rounded-xl hover:bg-emerald-500 transition-all shadow-sm flex items-center gap-1.5 text-xs font-bold cursor-pointer shrink-0"
                    title="Avisar Status via WhatsApp (Cadastro, Pedido, Entrega)"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    <span>Avisar Status</span>
                  </button>
                </div>
                {client.cpf && (
                  <div className="text-sm">
                    <span className="font-medium">CPF:</span> {client.cpf}
                  </div>
                )}
                {(client.street || client.number || client.neighborhood || client.city) && (
                  <div className="text-sm truncate">
                    <span className="font-medium">End:</span> {client.street}{client.number ? `, ${client.number}` : ''}{client.neighborhood ? ` - ${client.neighborhood}` : ''}{client.city ? ` - ${client.city}` : ''}
                  </div>
                )}
              </div>
              <div className="mt-auto pt-4 border-t flex items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">
                  <span className="font-medium text-foreground">{clientSalesCount}</span> compras realizadas
                </p>
                {primaryOverdue && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedBillingCalc(primaryOverdue);
                      setBillingChargeModalOpen(true);
                    }}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
                    title={`${clientOverdueItems.length} parcela(s) vencida(s) (${formatBRL(clientOverdueTotal)})`}
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    <span>Cobrar ({clientOverdueItems.length})</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {filteredClients.length === 0 && (
          <div className="col-span-full text-center py-12 text-muted-foreground bg-card border rounded-xl">
            {searchTerm ? 'Nenhum cliente encontrado para esta busca.' : 'Nenhum cliente cadastrado.'}
          </div>
        )}
      </div>
      {filteredClients.length > visibleClients.length && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={() => setVisibleClientLimit((prev) => prev + 36)}
            className="px-4 py-2 rounded-xl border bg-card hover:bg-muted text-xs font-semibold transition cursor-pointer"
          >
            Carregar mais clientes ({filteredClients.length - visibleClients.length} restantes)
          </button>
        </div>
      )}

      <ConfirmationModal
        isOpen={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
        title="Excluir Cliente"
        message="Tem certeza que deseja remover este cliente? Esta ação não pode ser desfeita."
        confirmText="Excluir"
      />

      {/* MODAL DE PRÉ-VISUALIZAÇÃO COMPLETA DO CLIENTE */}
      {selectedPreviewClient && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-3 sm:p-4 bg-black/95 backdrop-blur-md overflow-hidden">
          <div className="relative bg-[#0C0C0E] border border-white/10 rounded-2xl max-w-2xl w-full max-h-[82vh] sm:max-h-[85vh] flex flex-col shadow-2xl animate-fade-in text-white overflow-hidden">
            
            {/* Header with Title and Badges */}
            <div className="p-4 sm:p-8 pb-4 border-b border-white/5 relative shrink-0">
              {/* Close Button */}
              <button
                onClick={() => setSelectedPreviewClient(null)}
                className="absolute top-3 right-3 sm:top-6 sm:right-6 p-1.5 sm:p-2 rounded-full hover:bg-neutral-800 text-neutral-400 hover:text-white transition cursor-pointer z-10"
                title="Fechar"
              >
                <X className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>

              <div className="space-y-2 pr-8 sm:pr-10">
                <div className="flex flex-wrap gap-1.5 items-center">
                  <span className={`text-[9px] sm:text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                    selectedPreviewClient.token_cadastro || selectedPreviewClient.assinatura_base64
                      ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                      : 'bg-neutral-800 text-neutral-400 border border-white/5'
                  }`}>
                    {selectedPreviewClient.token_cadastro || selectedPreviewClient.assinatura_base64
                      ? 'Homologado via Link de Vendas'
                      : 'Cadastro Interno / Manual'}
                  </span>
                  
                  {selectedPreviewClient.assinatura_base64 && (
                    <span className="text-[9px] sm:text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#D4AF37]/10 text-[#D4AF37] border border-[#D4AF37]/20 flex items-center gap-1">
                      <Lock className="h-2.5 w-2.5" /> Assinado Digitalmente
                    </span>
                  )}
                </div>
                <h2 className="text-lg sm:text-2xl font-black mt-1 text-white truncate leading-tight">{selectedPreviewClient.name}</h2>
                <p className="text-[10px] sm:text-xs text-neutral-400 font-mono">ID: {selectedPreviewClient.id}</p>
              </div>

              {/* Quick Actions Bar */}
              <div className="flex flex-wrap gap-1.5 mt-3 sm:mt-4">
                <button
                  onClick={() => handleCopyClientData(selectedPreviewClient)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 sm:px-3 sm:py-1.5 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-white rounded-lg text-[11px] sm:text-xs font-semibold border border-white/5 transition-all cursor-pointer"
                  title="Copiar dados cadastrais para área de transferência"
                >
                  <Copy className="h-3 w-3 sm:h-3.5 sm:w-3.5" /> Copiar Ficha Técnica
                </button>
                <button
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 sm:px-3 sm:py-1.5 bg-[#D4AF37]/10 hover:bg-[#D4AF37]/25 text-[#D4AF37] hover:text-[#f3cd4a] rounded-lg text-[11px] sm:text-xs font-bold border border-[#D4AF37]/20 transition-all cursor-pointer"
                  title="Imprimir relatório completo ou salvar em PDF"
                >
                  <Printer className="h-3 w-3 sm:h-3.5 sm:w-3.5" /> Imprimir Ficha de Cadastro
                </button>
              </div>
            </div>

            {/* Scrollable Content Area */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-8 pt-4 pb-4 space-y-6 custom-scrollbar">
              {/* Seção 1: Dados Pessoais */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                  <User className="h-3.5 w-3.5" />
                  Informações Pessoais
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-neutral-900/60 border border-white/5 rounded-xl p-4">
                  <div>
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">CPF</span>
                    <span className="font-semibold text-sm text-neutral-200">{selectedPreviewClient.cpf || 'Não informado'}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Data de Nascimento</span>
                    <span className="font-semibold text-sm text-neutral-200">
                      {(() => {
                        if (!selectedPreviewClient.birth_date) return 'Não informada';
                        try {
                          const d = new Date(selectedPreviewClient.birth_date);
                          if (isNaN(d.getTime())) return 'Não informada';
                          return d.toLocaleDateString('pt-BR');
                        } catch (e) {
                          return 'Não informada';
                        }
                      })()}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">E-mail</span>
                    <span className="font-semibold text-sm truncate block text-neutral-200">{selectedPreviewClient.email || 'Não informado'}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Telefone / WhatsApp</span>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="font-semibold text-sm text-neutral-200">{selectedPreviewClient.phone || 'Não informado'}</span>
                      {selectedPreviewClient.phone && (
                        <button 
                          onClick={() => {
                            setStatusClientData({
                              name: selectedPreviewClient.name,
                              phone: selectedPreviewClient.phone
                            });
                            setStatusDefaultType('registration');
                            setStatusModalOpen(true);
                          }}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white px-2 py-1 rounded-lg text-xs font-bold transition-all shadow-sm flex items-center gap-1 cursor-pointer"
                          title="Avisar Status via WhatsApp"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          <span>Avisar Status</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Seção 2: Endereço Residencial */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5" />
                  Endereço Residencial
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 bg-neutral-900/60 border border-white/5 rounded-xl p-4">
                  <div className="col-span-2">
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Rua</span>
                    <span className="font-semibold text-sm text-neutral-200">{selectedPreviewClient.street || 'Não informada'}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Número</span>
                    <span className="font-semibold text-sm text-neutral-200">{selectedPreviewClient.number || 'S/N'}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Complemento</span>
                    <span className="font-semibold text-sm text-neutral-200">{selectedPreviewClient.complement || '-'}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Bairro</span>
                    <span className="font-semibold text-sm text-neutral-200">{selectedPreviewClient.neighborhood || 'Não informado'}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Cidade</span>
                    <span className="font-semibold text-sm text-neutral-200">{selectedPreviewClient.city || 'Não informada'}</span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Estado (UF)</span>
                    <span className="font-semibold text-sm text-neutral-200">{selectedPreviewClient.state || 'Não informado'}</span>
                  </div>
                  <div className="col-span-2 sm:col-span-4 border-t border-white/5 pt-2 mt-1">
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Endereço Completo</span>
                    <span className="font-semibold text-sm block leading-relaxed text-neutral-200">{selectedPreviewClient.address || 'Não informado'}</span>
                  </div>
                </div>
              </div>

              {/* Seção 3: Comprovação (Foto de Identificação, Documentos e Assinatura Digital) */}
              {(selectedPreviewClient.foto_cliente_url || selectedPreviewClient.documento_url || selectedPreviewClient.assinatura_base64) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                  {/* Foto de Identificação Facial do Cliente */}
                  {selectedPreviewClient.foto_cliente_url && (
                    <div className="space-y-3 sm:col-span-2">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                          <Camera className="h-3.5 w-3.5" />
                          Foto de Identificação Vinculada ao Cadastro
                        </h3>
                        <button
                          type="button"
                          onClick={() => handleDownloadFile(selectedPreviewClient.foto_cliente_url, `foto_cliente_${selectedPreviewClient.name.toLowerCase().replace(/\s+/g, '_')}.jpg`)}
                          className="inline-flex items-center gap-1 text-[10px] font-bold text-neutral-400 hover:text-white transition cursor-pointer"
                          title="Baixar foto do cliente"
                        >
                          <Download className="h-3 w-3 text-[#D4AF37]" /> Download JPG
                        </button>
                      </div>

                      <div className="border border-white/10 rounded-xl p-3 bg-neutral-900/40 flex flex-col sm:flex-row items-center gap-4">
                        <div className="h-36 w-32 bg-black rounded-lg overflow-hidden border border-[#D4AF37]/30 shrink-0 flex items-center justify-center">
                          <img
                            src={selectedPreviewClient.foto_cliente_url}
                            alt="Foto de identificação do cliente"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="space-y-1.5 text-center sm:text-left">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px] font-bold uppercase tracking-wider">
                            <Shield className="h-3 w-3" /> Identificação Facial Vinculada
                          </span>
                          <p className="text-xs text-neutral-300 leading-relaxed">
                            Fotografia registrada e vinculada ao cadastro para confirmação de identidade e eventual fornecimento às autoridades competentes, se necessário.
                          </p>
                          {selectedPreviewClient.foto_cliente_capturada_em && (
                            <p className="text-[11px] font-mono text-neutral-400">
                              Capturada em: {new Date(selectedPreviewClient.foto_cliente_capturada_em).toLocaleString('pt-BR')}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                  {/* Foto de Documento Interativa */}
                  {selectedPreviewClient.documento_url && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5" />
                          Foto do Documento (RG/CNH)
                        </h3>
                        {/* Interactive Viewer Controls */}
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => setPreviewDocZoom(prev => Math.max(50, prev - 25))}
                            className="p-1 bg-neutral-900 hover:bg-neutral-800 rounded text-neutral-400 hover:text-white transition"
                            title="Zoom Out"
                          >
                            <ZoomOut className="h-3 w-3" />
                          </button>
                          <span className="text-[10px] font-mono text-neutral-400 px-1">{previewDocZoom}%</span>
                          <button
                            onClick={() => setPreviewDocZoom(prev => Math.min(200, prev + 25))}
                            className="p-1 bg-neutral-900 hover:bg-neutral-800 rounded text-neutral-400 hover:text-white transition"
                            title="Zoom In"
                          >
                            <ZoomIn className="h-3 w-3" />
                          </button>
                          <button
                            onClick={() => setPreviewDocRotation(prev => (prev + 90) % 360)}
                            className="p-1 bg-neutral-900 hover:bg-neutral-800 rounded text-neutral-400 hover:text-white transition"
                            title="Rotacionar 90º"
                          >
                            <RotateCw className="h-3 w-3" />
                          </button>
                          <button
                            onClick={() => {
                              setPreviewDocZoom(100);
                              setPreviewDocRotation(0);
                            }}
                            className="p-1 bg-neutral-900 hover:bg-neutral-800 rounded text-neutral-400 hover:text-white transition"
                            title="Resetar"
                          >
                            <RefreshCw className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      <div className="border border-white/10 rounded-xl p-3 bg-neutral-900/40 flex flex-col items-center justify-between h-[240px]">
                        <div className="w-full h-[150px] bg-black/40 rounded-lg overflow-hidden flex items-center justify-center border border-white/5 relative">
                          <img 
                            src={selectedPreviewClient.documento_url} 
                            alt="Documento do Cliente" 
                            className="max-w-full max-h-full object-contain transition-transform duration-300"
                            style={{ 
                              transform: `scale(${previewDocZoom / 100}) rotate(${previewDocRotation}deg)`
                            }}
                          />
                        </div>
                        <div className="flex gap-3 w-full justify-center pt-2">
                          <a 
                            href={selectedPreviewClient.documento_url} 
                            target="_blank" 
                            rel="noreferrer" 
                            className="text-[10px] text-neutral-300 hover:text-white font-bold flex items-center gap-1"
                          >
                            <ExternalLink className="h-3 w-3 text-[#D4AF37]" /> Nova Aba
                          </a>
                          <button
                            onClick={() => handleDownloadFile(selectedPreviewClient.documento_url, `documento_${selectedPreviewClient.name.toLowerCase().replace(/\s+/g, '_')}.png`)}
                            className="text-[10px] text-neutral-300 hover:text-white font-bold flex items-center gap-1"
                          >
                            <Download className="h-3 w-3 text-[#D4AF37]" /> Download
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Assinatura Digital com Trilha */}
                  {selectedPreviewClient.assinatura_base64 && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                          <Check className="h-3.5 w-3.5" />
                          Assinatura Digitalizada
                        </h3>
                        <button
                          onClick={() => handleDownloadFile(selectedPreviewClient.assinatura_base64, `assinatura_${selectedPreviewClient.name.toLowerCase().replace(/\s+/g, '_')}.png`)}
                          className="inline-flex items-center gap-1 text-[10px] font-bold text-neutral-400 hover:text-white transition"
                          title="Baixar imagem da assinatura"
                        >
                          <Download className="h-3 w-3 text-[#D4AF37]" /> Download PNG
                        </button>
                      </div>

                      <div className="border border-white/10 rounded-xl p-3 bg-neutral-900/40 flex flex-col items-center justify-between h-[240px]">
                        <div className="w-full h-[150px] bg-white rounded-lg flex items-center justify-center p-2 border border-white/5 relative">
                          <img 
                            src={selectedPreviewClient.assinatura_base64} 
                            alt="Assinatura Digital" 
                            className="max-w-full max-h-full object-contain filter brightness-95" 
                          />
                          <div className="absolute top-1.5 right-1.5 bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 rounded-md p-0.5 px-1.5 text-[8px] font-black uppercase tracking-widest flex items-center gap-1">
                            <span className="h-1.5 w-1.5 bg-emerald-500 rounded-full animate-pulse" />
                            Autêntico
                          </div>
                        </div>
                        <div className="text-[9px] text-neutral-400 text-center pt-2 leading-tight">
                          Vinculado à trilha de segurança digital em conformidade com as diretrizes do ICP-Brasil.
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Seção 4: Trilha de Auditoria e Segurança (LGPD) */}
              {(selectedPreviewClient.security_ip || selectedPreviewClient.security_uuid) && (
                <div className="space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                    <Shield className="h-3.5 w-3.5" />
                    Trilha Digital de Segurança (LGPD)
                  </h3>
                  <div className="grid grid-cols-2 gap-4 bg-neutral-950 border border-white/5 rounded-xl p-4 font-mono text-[11px] text-neutral-400">
                    <div>
                      <span className="block text-[9px] text-neutral-500 uppercase font-bold tracking-wider">Endereço IP</span>
                      <span className="text-white font-semibold">{selectedPreviewClient.security_ip || '127.0.0.1'}</span>
                    </div>
                    <div>
                      <span className="block text-[9px] text-neutral-500 uppercase font-bold tracking-wider">Navegador</span>
                      <span className="text-white font-semibold truncate block" title={selectedPreviewClient.security_browser}>{selectedPreviewClient.security_browser || 'Desconhecido'}</span>
                    </div>
                    <div>
                      <span className="block text-[9px] text-neutral-500 uppercase font-bold tracking-wider">Dispositivo</span>
                      <span className="text-white font-semibold truncate block" title={selectedPreviewClient.security_device}>{selectedPreviewClient.security_device || 'Desconhecido'}</span>
                    </div>
                    <div>
                      <span className="block text-[9px] text-neutral-500 uppercase font-bold tracking-wider">Sistema Operacional</span>
                      <span className="text-white font-semibold">{selectedPreviewClient.security_os || 'Desconhecido'}</span>
                    </div>
                    <div className="col-span-2 border-t border-white/5 pt-2 mt-1">
                      <span className="block text-[9px] text-neutral-500 uppercase font-bold tracking-wider">ID Único de Segurança (Security UUID)</span>
                      <span className="text-[#D4AF37] font-semibold block truncate select-all">{selectedPreviewClient.security_uuid || 'Nenhum'}</span>
                    </div>
                    {selectedPreviewClient.token_cadastro && (
                      <div className="col-span-2">
                        <span className="block text-[9px] text-neutral-500 uppercase font-bold tracking-wider">Token de Cadastro Utilizado</span>
                        <span className="text-white font-semibold block truncate">{selectedPreviewClient.token_cadastro}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Seção 5: Perfil Financeiro & Crediário */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#D4AF37] flex items-center gap-1.5">
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Perfil Financeiro & Histórico Comercial
                </h3>
                <div className="grid grid-cols-2 gap-4 bg-neutral-900/60 border border-white/5 rounded-xl p-4">
                  <div className="text-center sm:text-left">
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Compras Realizadas</span>
                    <span className="text-xl sm:text-2xl font-black text-white font-mono tabular-nums">
                      {salesCountByClientId.get(selectedPreviewClient.id) || 0}
                    </span>
                  </div>
                  <div className="text-center sm:text-left">
                    <span className="block text-[10px] text-neutral-400 uppercase font-bold">Valor Total Comprado</span>
                    <span className="text-xl sm:text-2xl font-black text-emerald-400 font-mono tabular-nums">
                      {formatBRL(salesTotalByClientId.get(selectedPreviewClient.id) || 0)}
                    </span>
                  </div>
                </div>

                {(() => {
                  const clientOpenInstallments = billingPortfolio.allPendingInstallments.filter(
                    (it) =>
                      it.clientId === selectedPreviewClient.id ||
                      it.clientName?.toLowerCase() === selectedPreviewClient.name?.toLowerCase()
                  );
                  if (clientOpenInstallments.length === 0) {
                    return (
                      <div className="p-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 text-xs text-emerald-300 flex items-center gap-2">
                        <Check className="h-4 w-4 shrink-0" />
                        <span>Nenhuma parcela em aberto ou vencida para este cliente.</span>
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-2">
                      <div className="text-[11px] font-bold uppercase text-neutral-400 flex items-center justify-between">
                        <span>Parcelas em Aberto ({clientOpenInstallments.length})</span>
                        <span className="font-mono tabular-nums text-white">
                          Total em aberto: {formatBRL(clientOpenInstallments.reduce((s, i) => s + i.updatedTotal, 0))}
                        </span>
                      </div>
                      <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                        {clientOpenInstallments.map((instCalc) => {
                          const isOverdue =
                            instCalc.status === 'overdue' || instCalc.status === 'prolonged_overdue';
                          return (
                            <div
                              key={instCalc.id}
                              className={cn(
                                'p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs',
                                isOverdue
                                  ? 'bg-red-500/10 border-red-500/35'
                                  : 'bg-neutral-900/60 border-white/10'
                              )}
                            >
                              <div className="space-y-0.5 min-w-0">
                                <div className="font-bold text-white flex items-center gap-2 flex-wrap">
                                  <span>
                                    {instCalc.productName} · Parcela {instCalc.installmentIndex}/{instCalc.totalInstallments}
                                  </span>
                                  {isOverdue && (
                                    <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/30 text-[10px] font-bold">
                                      {instCalc.daysOverdue}d atraso
                                    </span>
                                  )}
                                  {instCalc.status === 'within_tolerance' && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[10px] font-bold">
                                      Tolerância ({instCalc.daysOverdue}/{instCalc.toleranceDays}d)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-neutral-400 font-mono tabular-nums">
                                  Venc.: {formatDueDateBR(instCalc.dueDate)} · Orig: {formatBRL(instCalc.originalAmount)}
                                  {instCalc.chargesApplied
                                    ? ` · Multa ${formatBRL(instCalc.lateFeeAmount)} + Juros ${formatBRL(instCalc.dailyInterestAmount)}`
                                    : ''}
                                </div>
                                <div className="text-xs font-bold text-white font-mono tabular-nums">
                                  Total Atualizado: {formatBRL(instCalc.updatedTotal)}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedBillingCalc(instCalc);
                                  setBillingChargeModalOpen(true);
                                }}
                                className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                                <span>Cobrar pelo WhatsApp</span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* Modal Footer - Fixed */}
            <div className="p-6 border-t border-white/5 flex flex-wrap items-center justify-between gap-3 shrink-0 bg-[#0C0C0E]">
              {pendingRemote.some(p => p.id === selectedPreviewClient.id) ? (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const clientToReject = selectedPreviewClient;
                      setSelectedPreviewClient(null);
                      rejectRemoteMutation.mutate(clientToReject);
                    }}
                    disabled={rejectRemoteMutation.isPending || approveRemoteMutation.isPending}
                    className="bg-red-500/20 hover:bg-red-500/30 text-red-400 border border-red-500/30 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    Recusar Solicitação
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const clientToApprove = selectedPreviewClient;
                      setSelectedPreviewClient(null);
                      openRemoteApprovalConfirm(clientToApprove);
                    }}
                    disabled={rejectRemoteMutation.isPending || approveRemoteMutation.isPending}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white px-5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shadow-md disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    Confirmar Cadastro
                  </button>
                </div>
              ) : <div />}

              <button
                type="button"
                onClick={() => setSelectedPreviewClient(null)}
                className="bg-[#D4AF37] hover:bg-[#B38F1D] text-black px-6 py-2 rounded-xl text-xs font-bold uppercase tracking-widest transition shadow-md cursor-pointer"
              >
                Fechar Visualização
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SEÇÃO OCULTA DE IMPRESSÃO (EXCLUSIVA PARA GERAR PDF/IMPRIMIR FICHA DE HOMOLOGAÇÃO) */}
      {selectedPreviewClient && (
        <div className="hidden print:block bg-white text-black p-10 font-sans text-xs leading-relaxed max-w-4xl mx-auto space-y-6">
          <div className="border-b-2 border-black pb-4 flex justify-between items-end">
            <div>
              <h1 className="text-lg font-black uppercase tracking-wide">Ficha de Homologação Cadastral</h1>
              <p className="text-[10px] text-gray-500 font-bold uppercase tracking-wider mt-0.5">Laudo de Auditoria de Segurança Digital - LGPD</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] font-mono font-bold text-gray-700">ID CADASTRAL: {selectedPreviewClient.id}</p>
              <p className="text-[9px] text-gray-500">Emitido em: {new Date().toLocaleDateString('pt-BR')} às {new Date().toLocaleTimeString('pt-BR')}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-x-8 gap-y-4">
            {/* Dados Pessoais */}
            <div className="col-span-2 border-b border-gray-200 pb-2">
              <h2 className="text-xs font-black uppercase tracking-widest text-gray-900 border-l-4 border-black pl-2">1. Informações do Cliente</h2>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Nome Completo</span>
              <span className="font-bold text-sm text-black">{selectedPreviewClient.name}</span>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Cadastro de Pessoa Física (CPF)</span>
              <span className="font-bold text-sm text-black">{selectedPreviewClient.cpf || 'Não informado'}</span>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Data de Nascimento</span>
              <span className="font-semibold text-black">
                {(() => {
                  if (!selectedPreviewClient.birth_date) return 'Não informada';
                  try {
                    const d = new Date(selectedPreviewClient.birth_date);
                    if (isNaN(d.getTime())) return 'Não informada';
                    return d.toLocaleDateString('pt-BR');
                  } catch (e) {
                    return 'Não informada';
                  }
                })()}
              </span>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Telefone / Celular</span>
              <span className="font-semibold text-black">{selectedPreviewClient.phone || 'Não informado'}</span>
            </div>
            <div className="col-span-2">
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Endereço de E-mail</span>
              <span className="font-semibold text-black">{selectedPreviewClient.email || 'Não informado'}</span>
            </div>

            {/* Endereço */}
            <div className="col-span-2 border-b border-gray-200 pb-2 mt-4">
              <h2 className="text-xs font-black uppercase tracking-widest text-gray-900 border-l-4 border-black pl-2">2. Endereço Residencial</h2>
            </div>
            <div className="col-span-2">
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Endereço Completo</span>
              <span className="font-semibold text-black text-sm">{selectedPreviewClient.address || 'Não informado'}</span>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Rua</span>
              <span className="font-semibold text-black">{selectedPreviewClient.street || 'Não informada'}</span>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Número / Complemento</span>
              <span className="font-semibold text-black">{selectedPreviewClient.number || 'S/N'} {selectedPreviewClient.complement ? ` - ${selectedPreviewClient.complement}` : ''}</span>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Bairro</span>
              <span className="font-semibold text-black">{selectedPreviewClient.neighborhood || 'Não informado'}</span>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">CEP / Cidade / Estado</span>
              <span className="font-semibold text-black">{selectedPreviewClient.cep ? `${selectedPreviewClient.cep} - ` : ''}{selectedPreviewClient.city || 'Não informada'}/{selectedPreviewClient.state || 'UF'}</span>
            </div>

            {/* Trilha Digital */}
            <div className="col-span-2 border-b border-gray-200 pb-2 mt-4">
              <h2 className="text-xs font-black uppercase tracking-widest text-gray-900 border-l-4 border-black pl-2">3. Trilha Eletrônica de Auditoria (LGPD)</h2>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Endereço de IP</span>
              <span className="font-mono text-black">{selectedPreviewClient.security_ip || '127.0.0.1'}</span>
            </div>
            <div>
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Sistema Operacional / Dispositivo</span>
              <span className="font-semibold text-black">{selectedPreviewClient.security_os || 'Não identificado'} ({selectedPreviewClient.security_device || 'Desconhecido'})</span>
            </div>
            <div className="col-span-2">
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Navegador do Usuário</span>
              <span className="font-semibold text-black truncate block">{selectedPreviewClient.security_browser || 'Não identificado'}</span>
            </div>
            <div className="col-span-2">
              <span className="block text-[8px] font-bold text-gray-500 uppercase">Chave de Auditoria Única (Security UUID)</span>
              <span className="font-mono font-bold text-gray-800 text-sm">{selectedPreviewClient.security_uuid || 'N/A'}</span>
            </div>
            {selectedPreviewClient.token_cadastro && (
              <div className="col-span-2">
                <span className="block text-[8px] font-bold text-gray-500 uppercase">Token de Registro Utilizado</span>
                <span className="font-mono text-gray-700">{selectedPreviewClient.token_cadastro}</span>
              </div>
            )}
          </div>

          {/* Imagens de Identificação, Assinatura e Documento para impressão */}
          <div className="grid grid-cols-3 gap-4 pt-6 border-t border-gray-200">
            {selectedPreviewClient.foto_cliente_url && (
              <div className="space-y-2">
                <h3 className="text-[10px] font-black uppercase tracking-wider text-gray-800">Anexo: Foto de Identificação</h3>
                <div className="border border-gray-300 rounded p-2 bg-gray-50 h-[180px] flex flex-col items-center justify-between">
                  <div className="h-[130px] w-full flex items-center justify-center">
                    <img src={selectedPreviewClient.foto_cliente_url} className="max-h-full max-w-full object-contain rounded" alt="Foto do cliente para impressão" />
                  </div>
                  <div className="text-[8px] text-gray-500 text-center w-full border-t border-gray-200 pt-1">
                    {selectedPreviewClient.foto_cliente_capturada_em
                      ? `Registrada em ${new Date(selectedPreviewClient.foto_cliente_capturada_em).toLocaleString('pt-BR')}`
                      : 'Vinculada ao cadastro'}
                  </div>
                </div>
              </div>
            )}

            {selectedPreviewClient.documento_url && (
              <div className="space-y-2">
                <h3 className="text-[10px] font-black uppercase tracking-wider text-gray-800">Anexo: Documento de Identidade (RG/CNH)</h3>
                <div className="border border-gray-300 rounded p-2 bg-gray-50 h-[180px] flex items-center justify-center">
                  <img src={selectedPreviewClient.documento_url} className="max-h-full max-w-full object-contain" alt="Documento para impressão" />
                </div>
              </div>
            )}

            {selectedPreviewClient.assinatura_base64 && (
              <div className="space-y-2">
                <h3 className="text-[10px] font-black uppercase tracking-wider text-gray-800">Anexo: Assinatura Eletrônica Digitalizada</h3>
                <div className="border border-gray-300 rounded p-2 bg-white h-[180px] flex flex-col items-center justify-between">
                  <div className="h-[120px] w-full flex items-center justify-center">
                    <img src={selectedPreviewClient.assinatura_base64} className="max-h-full max-w-full object-contain filter contrast-125" alt="Assinatura para impressão" />
                  </div>
                  <div className="text-[8px] text-gray-500 text-center leading-tight border-t border-gray-100 w-full pt-1.5 font-sans">
                    Assinado eletronicamente pelo titular do cadastro. Autenticidade reconhecida por trilha criptográfica associada de acordo com Medida Provisória 2.200-2/2001.
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Legal Stamp / Footer for Print */}
          <div className="pt-8 border-t border-black mt-8 text-[9px] text-gray-500 flex justify-between items-center">
            <div className="space-y-0.5">
              <p className="font-bold text-gray-700 uppercase">Termo de Conformidade Digital</p>
              <p>Este cadastro goza de presunção de integridade nos termos do Art. 10 da MP nº 2.200-2.</p>
            </div>
            <div className="border border-black p-2 text-center rounded uppercase font-black text-black tracking-widest text-[8px]">
              Homologado
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE CONFIRMAÇÃO ANTES DE FINALIZAR O CADASTRO */}
      {pendingConfirmAction && (
        <div
          onClick={() => !addMutation.isPending && !approveRemoteMutation.isPending && setPendingConfirmAction(null)}
          className="fixed inset-0 z-[115] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-card text-foreground border border-border rounded-2xl shadow-2xl overflow-hidden my-auto animate-in zoom-in-95 duration-150"
          >
            <div className="p-5 border-b border-border flex items-center justify-between gap-3 bg-muted/20">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center text-emerald-500 shrink-0">
                  <Shield className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base">
                    {pendingConfirmAction.mode === 'approve_remote'
                      ? 'Confirmar Aprovação de Cadastro'
                      : 'Confirmar Cadastro do Cliente'}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Revise os dados abaixo antes de gravar e notificar os dispositivos.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingConfirmAction(null)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {pendingConfirmAction.duplicateMatch && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-400 flex items-start gap-2.5">
                  <Info className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Possível cadastro existente detectado</p>
                    <p className="text-[11px] opacity-90 mt-0.5">
                      Já existe o cliente <strong>{pendingConfirmAction.duplicateMatch.name}</strong> com mesmo telefone ou CPF. Confirme apenas se deseja criar um novo registro.
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-xl bg-muted/20 border border-border">
                <div className="sm:col-span-2">
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Nome Completo</span>
                  <span className="font-bold text-sm text-foreground">{pendingConfirmAction.payload.name}</span>
                </div>
                <div>
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">WhatsApp / Telefone</span>
                  <span className="font-semibold text-foreground">{pendingConfirmAction.payload.phone || 'Não informado'}</span>
                </div>
                <div>
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">CPF</span>
                  <span className="font-semibold text-foreground">{pendingConfirmAction.payload.cpf || 'Não informado'}</span>
                </div>
                <div>
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">E-mail</span>
                  <span className="font-semibold text-foreground truncate block">{pendingConfirmAction.payload.email || 'Não informado'}</span>
                </div>
                <div>
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Cidade / UF</span>
                  <span className="font-semibold text-foreground">
                    {pendingConfirmAction.payload.city ? `${pendingConfirmAction.payload.city}/${pendingConfirmAction.payload.state || '-'}` : 'Não informada'}
                  </span>
                </div>
                {pendingConfirmAction.payload.address && (
                  <div className="sm:col-span-2">
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Endereço</span>
                    <span className="font-medium text-foreground">{pendingConfirmAction.payload.address}</span>
                  </div>
                )}
                <div className="sm:col-span-2 pt-2 border-t border-border flex flex-wrap items-center gap-2">
                  {pendingConfirmAction.payload.foto_cliente_url && (
                    <img
                      src={pendingConfirmAction.payload.foto_cliente_url}
                      alt="Foto do cliente"
                      className="h-10 w-10 rounded-lg object-cover border border-[#D4AF37]/40 shrink-0"
                    />
                  )}
                  <span className={cn(
                    "px-2.5 py-1 rounded-lg text-[10px] font-bold border",
                    pendingConfirmAction.payload.foto_cliente_url
                      ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                      : "bg-muted text-muted-foreground border-border"
                  )}>
                    Foto do Cliente: {pendingConfirmAction.payload.foto_cliente_url ? 'Capturada' : 'Opcional (Sem foto)'}
                  </span>
                  <span className={cn(
                    "px-2.5 py-1 rounded-lg text-[10px] font-bold border",
                    pendingConfirmAction.payload.documento_url
                      ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                      : "bg-muted text-muted-foreground border-border"
                  )}>
                    Documento RG/CNH: {pendingConfirmAction.payload.documento_url ? 'Anexado' : 'Opcional (Sem anexo)'}
                  </span>
                  <span className={cn(
                    "px-2.5 py-1 rounded-lg text-[10px] font-bold border",
                    pendingConfirmAction.payload.assinatura_base64
                      ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                      : "bg-muted text-muted-foreground border-border"
                  )}>
                    Assinatura Digital: {pendingConfirmAction.payload.assinatura_base64 ? 'Coletada' : 'Sem assinatura'}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-5 border-t border-border bg-muted/20 flex flex-col-reverse sm:flex-row justify-end gap-2.5">
              <button
                type="button"
                disabled={addMutation.isPending || approveRemoteMutation.isPending}
                onClick={() => setPendingConfirmAction(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-muted hover:bg-muted/80 text-muted-foreground font-bold text-xs transition cursor-pointer"
              >
                Voltar e Revisar
              </button>
              <button
                type="button"
                disabled={addMutation.isPending || approveRemoteMutation.isPending}
                onClick={() => {
                  if (pendingConfirmAction.mode === 'approve_remote' && pendingConfirmAction.remoteClient) {
                    approveRemoteMutation.mutate(pendingConfirmAction.remoteClient);
                  } else {
                    addMutation.mutate(pendingConfirmAction.payload);
                  }
                }}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md transition cursor-pointer disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {addMutation.isPending || approveRemoteMutation.isPending
                  ? 'Confirmando...'
                  : 'Confirmar Cadastro'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE CONFIRMAÇÃO CONCLUÍDA (COMPROVANTE DE CADASTRO) */}
      {confirmedClientReceipt && (
        <div
          onClick={() => setConfirmedClientReceipt(null)}
          className="fixed inset-0 z-[115] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-card text-foreground border border-emerald-500/30 rounded-2xl shadow-2xl overflow-hidden my-auto animate-in zoom-in-95 duration-150"
          >
            <div className="p-6 text-center space-y-4">
              <div className="h-14 w-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-500 mx-auto">
                <Check className="h-7 w-7" />
              </div>

              <div>
                <span className="inline-block text-[10px] font-bold uppercase tracking-widest text-emerald-500 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 rounded-md mb-2">
                  Cadastro Homologado & Sincronizado
                </span>
                <h3 className="text-lg font-bold">Cadastro Confirmado!</h3>
                <p className="text-xs text-muted-foreground mt-1">
                  Os dados de <strong>{confirmedClientReceipt.name}</strong> foram gravados e notificados em tempo real.
                </p>
              </div>

              <div className="p-3.5 rounded-xl bg-muted/20 border border-border text-left text-xs space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Cliente:</span>
                  <span className="font-bold text-right">{confirmedClientReceipt.name}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">WhatsApp:</span>
                  <span className="font-semibold text-right">{confirmedClientReceipt.phone || '-'}</span>
                </div>
                {confirmedClientReceipt.cpf && (
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">CPF:</span>
                    <span className="font-semibold text-right">{confirmedClientReceipt.cpf}</span>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2 pt-1">
                {confirmedClientReceipt.phone && (
                  <button
                    type="button"
                    onClick={() => {
                      const c = confirmedClientReceipt;
                      setConfirmedClientReceipt(null);
                      setStatusClientData({ name: c.name, phone: c.phone });
                      setStatusDefaultType('registration');
                      setStatusModalOpen(true);
                    }}
                    className="min-h-[44px] w-full bg-[#25D366] hover:bg-[#20ba59] text-black font-bold text-xs rounded-xl flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <MessageCircle className="h-4 w-4" />
                    Enviar Confirmação no WhatsApp
                  </button>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyClientData(confirmedClientReceipt)}
                    className="flex-1 min-h-[44px] bg-muted hover:bg-muted/80 text-foreground font-semibold text-xs rounded-xl flex items-center justify-center gap-1.5 transition cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copiar Ficha
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmedClientReceipt(null)}
                    className="flex-1 min-h-[44px] bg-primary hover:bg-primary/90 text-primary-foreground font-bold text-xs rounded-xl transition cursor-pointer"
                  >
                    Concluir
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE STATUS WHATSAPP */}
      {statusModalOpen && (
        <Suspense fallback={null}>
          <WhatsAppStatusModal
            isOpen={statusModalOpen}
            onClose={() => setStatusModalOpen(false)}
            clientName={statusClientData?.name || ''}
            clientPhone={statusClientData?.phone || ''}
            itemName={statusClientData?.itemName || ''}
            defaultStatusType={statusDefaultType}
          />
        </Suspense>
      )}

      {/* MODAL DE COBRANÇA INTELIGENTE E JUROS DIÁRIOS WHATSAPP */}
      {billingChargeModalOpen && (
        <Suspense fallback={null}>
          <BillingChargeModal
            isOpen={billingChargeModalOpen}
            onClose={() => {
              setBillingChargeModalOpen(false);
              setSelectedBillingCalc(null);
            }}
            calculation={selectedBillingCalc}
          />
        </Suspense>
      )}
    </div>
  );
}
