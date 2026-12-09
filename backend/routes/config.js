const express = require('express');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pool } = require('../config/db');
const { authMiddleware, adminOnly } = require('../middleware/auth');
const { printTicketText, printTicketImage } = require('../services/ticketPrinterService');
const { createUser, updateUser, publicUser } = require('../services/userService');
const upload = require('../middleware/upload');
const { isLegacyBusiness } = require('../db/initTenancy');

const router = express.Router();

function resolvePrintableLogoPath(logoUrl = '') {
  if (!logoUrl || String(logoUrl).startsWith('data:')) return '';

  const cleanUrl = String(logoUrl).split('?')[0].replace(/\\/g, '/').replace(/^\/+/, '');
  const candidates = [];

  if (cleanUrl.startsWith('uploads/')) {
    candidates.push(path.resolve(require('../config/storage').uploadDir, cleanUrl.slice('uploads/'.length)));
  }

  if (cleanUrl.startsWith('img/')) {
    candidates.push(path.resolve(__dirname, '..', '..', 'frontend', cleanUrl));
  }

  if (path.isAbsolute(logoUrl)) {
    candidates.push(logoUrl);
  }

  return candidates.find(candidate => {
    try {
      return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
    } catch (err) {
      return false;
    }
  }) || '';
}

function getSystemPrinters() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve([]);
      return;
    }

    const resolveFromRegistry = () => {
      execFile(
        'reg.exe',
        ['query', 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Devices'],
        { windowsHide: true, timeout: 8000 },
        (error, stdout) => {
          if (error || !stdout.trim()) {
            resolve([]);
            return;
          }

          const printers = stdout
            .split(/\r?\n/)
            .map(line => line.match(/^\s{4}(.+?)\s+REG_SZ\s+/))
            .filter(Boolean)
            .map(match => ({ name: match[1].trim(), isDefault: false }))
            .filter(printer => printer.name)
            .sort((a, b) => a.name.localeCompare(b.name));

          resolve(printers);
        }
      );
    };

    const command = `
Add-Type -AssemblyName System.Drawing;
$printers = Get-CimInstance Win32_Printer | ForEach-Object {
  $paperMm = $null
  try {
    $settings = New-Object System.Drawing.Printing.PrinterSettings
    $settings.PrinterName = $_.Name
    if ($settings.IsValid) {
      $paper = $settings.DefaultPageSettings.PaperSize
      if ($paper -and $paper.Width -gt 0) {
        $paperMm = [Math]::Round(($paper.Width / 100) * 25.4, 1)
      }
    }
  } catch {}
  [PSCustomObject]@{
    Name = $_.Name
    Default = $_.Default
    PaperMm = $paperMm
    TicketPaper = if ($paperMm -and $paperMm -le 65) { '58mm' } else { '80mm' }
  }
};
$printers | ConvertTo-Json -Compress
`;

    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { windowsHide: true, timeout: 8000 },
      (error, stdout) => {
        if (error || !stdout.trim()) {
          resolveFromRegistry();
          return;
        }

        try {
          const parsed = JSON.parse(stdout.trim());
          const printers = (Array.isArray(parsed) ? parsed : [parsed])
            .map(printer => ({
              name: printer.Name || '',
              isDefault: Boolean(printer.Default),
              paperMm: printer.PaperMm || null,
              ticketPaper: printer.TicketPaper || (Number(printer.PaperMm) <= 65 ? '58mm' : '80mm')
            }))
            .filter(printer => printer.name)
            .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
          if (printers.length) resolve(printers);
          else resolveFromRegistry();
        } catch (err) {
          resolveFromRegistry();
        }
      }
    );
  });
}

// Configuracion del negocio
router.get('/negocio', authMiddleware, async (req, res) => {
  if (!req.user.negocio_id) return res.status(403).json({ error: 'Negocio no asociado' });
  try {
    const result = await pool.query('SELECT * FROM configuracion WHERE negocio_id = $1', [req.user.negocio_id]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Configuracion del negocio no encontrada' });
    res.json({ ...result.rows[0], legacy_business: await isLegacyBusiness(pool, req.user.negocio_id) });
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener configuracion' });
  }
});

router.put('/negocio', authMiddleware, adminOnly, async (req, res) => {
  if (!req.user.negocio_id) return res.status(403).json({ error: 'Negocio no asociado' });
  try {
    const {
      zona_horaria,
      nombre,
      direccion,
      telefono,
      whatsapp,
      redes_sociales,
      terminos_legales,
      logo_url,
      logo_ticket_url,
      impresora_ticket,
      papel_ticket,
      auto_imprimir_ticket
    } = req.body;
    if (zona_horaria !== undefined && zona_horaria !== '') {
      if (typeof zona_horaria !== 'string' || zona_horaria.length > 100) return res.status(400).json({ error: 'Zona horaria inválida.' });
      try { new Intl.DateTimeFormat('es-MX', { timeZone: zona_horaria }); }
      catch { return res.status(400).json({ error: 'Zona horaria inválida.' }); }
    }
    const currentResult = await pool.query(
      'SELECT impresora_ticket, papel_ticket, auto_imprimir_ticket FROM configuracion WHERE negocio_id = $1', [req.user.negocio_id]
    );
    const currentPrintConfig = currentResult.rows[0] || {};
    for (const url of new Set([logo_url, logo_ticket_url].filter(Boolean))) {
      const owned = await pool.query('SELECT url FROM negocio_logos WHERE url = $1 AND negocio_id = $2', [url, req.user.negocio_id]);
      if (!owned.rows.length) return res.status(403).json({ error: 'El logo no pertenece al negocio de la sesion.' });
    }
    const preservedPrinter = impresora_ticket === undefined
      ? (currentPrintConfig.impresora_ticket || '')
      : (impresora_ticket || '');
    const preservedPaper = papel_ticket === undefined
      ? (currentPrintConfig.papel_ticket || '80mm')
      : (papel_ticket === '58mm' ? '58mm' : '80mm');
    const preservedAutoPrint = auto_imprimir_ticket === undefined
      ? (currentPrintConfig.auto_imprimir_ticket !== false)
      : (auto_imprimir_ticket !== false);
    await pool.query(
      `INSERT INTO configuracion (
         negocio_id, nombre, direccion, telefono, whatsapp, redes_sociales, terminos_legales,
         logo_url, logo_ticket_url, impresora_ticket, papel_ticket, auto_imprimir_ticket
       )
       VALUES ($12, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (negocio_id) DO UPDATE SET
         nombre = $1,
         direccion = $2,
         telefono = $3,
         whatsapp = $4,
         redes_sociales = $5,
         terminos_legales = $6,
         logo_url = $7,
         logo_ticket_url = $8,
         impresora_ticket = $9,
         papel_ticket = $10,
         auto_imprimir_ticket = $11`,
      [
        nombre,
        direccion,
        telefono,
        whatsapp,
        redes_sociales,
        terminos_legales,
        logo_url || '',
        logo_ticket_url || '',
        preservedPrinter,
        preservedPaper,
        preservedAutoPrint,
        req.user.negocio_id
      ]
    );
    if (zona_horaria !== undefined) {
      await pool.query('UPDATE configuracion SET zona_horaria = $1 WHERE negocio_id = $2', [zona_horaria || null, req.user.negocio_id]);
    }
    res.json({ message: 'Configuración actualizada' });
  } catch (error) {
    res.status(500).json({ error: 'Error al actualizar configuracion' });
  }
});

router.post('/logo', authMiddleware, adminOnly, upload.single('logo'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No se recibió ningún logo.' });
    }

    await pool.query('INSERT INTO negocio_logos (url, negocio_id) VALUES ($1, $2)', [`/uploads/${req.file.filename}`, req.user.negocio_id]);
    res.json({
      url: `/uploads/${req.file.filename}`,
      filename: req.file.filename
    });
  } catch (error) {
    res.status(500).json({ error: 'Error al subir logo del negocio' });
  }
});

router.get('/impresoras', authMiddleware, adminOnly, async (req, res) => {
  try {
    const printers = await getSystemPrinters();
    res.json(printers);
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener impresoras' });
  }
});

router.post('/imprimir-ticket', authMiddleware, async (req, res) => {
  try {
    const {
      text,
      imageData,
      printerName,
      paper,
      detectedPaper,
      copies,
      logoUrl,
      pixelWidth,
      pixelHeight,
      dpi
    } = req.body;
    if (imageData) {
      await printTicketImage({
        imageData,
        printerName,
        paper: paper || detectedPaper || 'auto',
        copies,
        pixelWidth,
        pixelHeight,
        dpi
      });
    } else {
      await printTicketText({
        text,
        printerName,
        paper: paper || detectedPaper || 'auto',
        copies,
        logoPath: resolvePrintableLogoPath(logoUrl)
      });
    }
    res.json({ message: 'Ticket enviado a impresora' });
  } catch (error) {
    res.status(500).json({
      error: error.message || 'Error al imprimir ticket'
    });
  }
});

// Usuarios
router.get('/usuarios', authMiddleware, adminOnly, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, username, rol, nombre, correo, telefono, activo, fecha_creacion
       FROM usuarios
       WHERE negocio_id=app_tenant_id()
       ORDER BY fecha_creacion DESC, id DESC`
    );
    res.json(result.rows.map(publicUser));
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener usuarios' });
  }
});

router.post('/usuarios', authMiddleware, adminOnly, async (req, res) => {
  try {
    const user = await createUser(req.body, { requireContact: false });
    res.status(201).json(user);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    res.status(500).json({ error: 'Error al crear usuario' });
  }
});

router.put('/usuarios/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    const user = await updateUser(req.params.id, req.body);
    res.json(user);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    res.status(500).json({ error: 'Error al actualizar usuario' });
  }
});

router.delete('/usuarios/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    if (Number(req.params.id) === Number(req.user.id)) {
      return res.status(400).json({ error: 'No puedes desactivar tu propio usuario.' });
    }
    await pool.query('UPDATE usuarios SET activo = false, session_version = session_version + 1 WHERE negocio_id = app_tenant_id() AND id = $1', [req.params.id]);
    res.json({ message: 'Usuario desactivado' });
  } catch (error) {
    res.status(500).json({ error: 'Error al desactivar usuario' });
  }
});

module.exports = router;
