import { toast } from 'sonner';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { checkAndRequestStoragePermission } from '../utils/permissionUtils';

async function waitForImagesAndSignatures(container: HTMLElement) {
  const images = Array.from(container.querySelectorAll('img'));
  await Promise.all(
    images.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise((resolve) => {
        img.onload = resolve;
        img.onerror = resolve;
      });
    })
  );

  let attempts = 0;
  while (attempts < 50) {
    const signatureElements = Array.from(container.querySelectorAll('[data-signature-loaded]'));
    const wrappers = Array.from(container.querySelectorAll('.signature-wrapper'));
    if (wrappers.length > 0) {
      const allLoaded =
        signatureElements.length === wrappers.length &&
        signatureElements.every((el) => el.getAttribute('data-signature-loaded') === 'true');
      if (allLoaded) break;
    } else if (attempts > 3) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    attempts++;
  }
}

export async function downloadPromissoryElementAsPDF(
  containerEl: HTMLElement,
  fileName: string,
  shareTitle = 'Nota Promissória GODSHOP'
): Promise<void> {
  const toastId = toast.loading('Gerando PDF da Nota Promissória...');
  const originalStyle = containerEl.style.cssText;
  const originalScrollY = window.scrollY;

  try {
    await waitForImagesAndSignatures(containerEl);

    const html2canvas = (await import('html2canvas-pro')).default;
    const { jsPDF } = await import('jspdf');

    // Temporarily isolate width to crisp A4 proportions for clean capture
    containerEl.style.width = '794px';
    containerEl.style.height = 'auto';
    containerEl.style.maxHeight = 'none';
    containerEl.style.overflow = 'visible';
    containerEl.style.backgroundColor = '#ffffff';

    window.scrollTo(0, 0);
    await new Promise((resolve) => setTimeout(resolve, 400));

    const noteCards = Array.from(
      containerEl.querySelectorAll<HTMLElement>('[data-promissory-card="true"]')
    );
    const targets = noteCards.length > 0 ? noteCards : [containerEl];

    const pdf = new jsPDF('p', 'mm', 'a4');
    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = pdf.internal.pageSize.getHeight();
    const margin = 8;
    const maxRenderWidth = pdfWidth - margin * 2;
    const maxRenderHeight = pdfHeight - margin * 2;

    let firstPageUsed = false;

    for (const target of targets) {
      const canvas = await html2canvas(target, {
        scale: 2.5,
        useCORS: true,
        allowTaint: true,
        logging: false,
        backgroundColor: '#ffffff',
        width: 794,
        height: target.scrollHeight + 16,
        windowWidth: 794,
        onclone: (_clonedDoc, element) => {
          const el = element as HTMLElement;
          el.style.width = '794px';
          el.style.height = 'auto';
          el.style.backgroundColor = '#ffffff';
          const allNodes = el.querySelectorAll<HTMLElement>('*');
          allNodes.forEach((node) => {
            if (node.style.overflow === 'hidden' || node.style.overflowY === 'auto') {
              node.style.overflow = 'visible';
              node.style.maxHeight = 'none';
            }
            if (node.style.backdropFilter) node.style.backdropFilter = 'none';
          });
        },
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.96);
      const imgProps = pdf.getImageProperties(imgData);
      let renderWidth = maxRenderWidth;
      let renderHeight = (imgProps.height * renderWidth) / imgProps.width;

      // Scale cleanly to fit single A4 page if slightly taller
      if (renderHeight > maxRenderHeight) {
        const ratio = maxRenderHeight / renderHeight;
        renderHeight = maxRenderHeight;
        renderWidth = renderWidth * ratio;
      }

      if (firstPageUsed) {
        pdf.addPage();
      }
      firstPageUsed = true;

      const xOffset = (pdfWidth - renderWidth) / 2;
      pdf.addImage(imgData, 'JPEG', xOffset, margin, renderWidth, renderHeight, undefined, 'FAST');
    }

    containerEl.style.cssText = originalStyle;
    window.scrollTo(0, originalScrollY);

    if (Capacitor.isNativePlatform()) {
      const pdfDataUri = pdf.output('datauristring');
      const base64Data = pdfDataUri.split(',')[1];
      try {
        await checkAndRequestStoragePermission();
        await Filesystem.writeFile({
          path: fileName,
          data: base64Data,
          directory: Directory.Cache,
          recursive: true,
        });
        const uriResult = await Filesystem.getUri({
          path: fileName,
          directory: Directory.Cache,
        });
        const { Share } = await import('@capacitor/share');
        await Share.share({
          title: shareTitle,
          text: shareTitle,
          url: uriResult.uri,
          dialogTitle: 'Compartilhar Nota Promissória em PDF',
        });
        toast.success('PDF pronto para compartilhar!', { id: toastId });
      } catch (e) {
        pdf.save(fileName);
        toast.success('PDF baixado com sucesso!', { id: toastId });
      }
    } else {
      pdf.save(fileName);
      toast.success('PDF da Nota Promissória baixado com sucesso!', { id: toastId });
    }
  } catch (err: any) {
    containerEl.style.cssText = originalStyle;
    window.scrollTo(0, originalScrollY);
    console.error('Erro ao gerar PDF da Nota Promissória:', err);
    toast.error('Erro ao gerar PDF: ' + (err?.message || 'Falha desconhecida'), { id: toastId });
  }
}

export function printPromissoryElement(
  containerEl: HTMLElement,
  title = 'Nota Promissória - GODSHOP'
): void {
  const printWindow = window.open('', '_blank', 'width=900,height=950');
  if (!printWindow) {
    toast.error('Pop-up bloqueado! Permita pop-ups para imprimir.');
    return;
  }

  const styles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))
    .map((s) => s.outerHTML)
    .join('\n');

  printWindow.document.write(`
    <html>
      <head>
        <title>${title}</title>
        ${styles}
        <style>
          @media print {
            body { background: #ffffff !important; margin: 0; padding: 12mm; }
            .no-print-in-title { display: none !important; }
            [data-promissory-card="true"] {
              break-inside: avoid;
              page-break-inside: avoid;
              page-break-after: always;
              box-shadow: none !important;
            }
            [data-promissory-card="true"]:last-child {
              page-break-after: auto;
            }
          }
        </style>
      </head>
      <body class="bg-white p-6">
        ${containerEl.innerHTML}
        <script>
          window.onload = () => setTimeout(() => { window.print(); window.close(); }, 800);
        </script>
      </body>
    </html>
  `);
  printWindow.document.close();
}
