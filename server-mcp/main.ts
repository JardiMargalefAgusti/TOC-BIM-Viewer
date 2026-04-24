import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as FRAGS from "@thatopen/fragments";
import * as fs from "node:fs";
import * as path from "node:path";
import { WebSocketServer } from "ws";
import { execSync } from "node:child_process";

// --- Graceful port cleanup ---
const WS_PORT = Number(process.env.MCP_WS_PORT) || 3002;

function killProcessOnPort(port: number): void {
  try {
    const result = execSync(
      `netstat -ano | findstr :${port} | findstr LISTENING`,
      { encoding: "utf-8", timeout: 5000 }
    ).trim();
    if (result) {
      const lines = result.split("\n");
      const pids = new Set<string>();
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        const pid = parts[parts.length - 1];
        if (pid && pid !== "0" && pid !== String(process.pid)) {
          pids.add(pid);
        }
      }
      for (const pid of pids) {
        try {
          execSync(`taskkill /PID ${pid} /F`, { timeout: 5000 });
          console.error(`[BIM MCP] Killed zombie process PID ${pid} on port ${port}`);
        } catch {
          // Process may have already exited
        }
      }
      // Small delay to let OS release the port
      if (pids.size > 0) {
        execSync("ping -n 2 127.0.0.1 >nul", { timeout: 5000 });
      }
    }
  } catch {
    // No process found on port - clean state, nothing to do
  }
}

// Kill any zombie before starting
killProcessOnPort(WS_PORT);

// Create WebSocket server with retry logic
function createWebSocketServer(port: number, retries = 3): WebSocketServer {
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const server = new WebSocketServer({ port });
      console.error(`[BIM MCP] WebSocket server started on port ${port} (attempt ${attempt})`);
      return server;
    } catch (err: any) {
      lastError = err;
      if (err.code === "EADDRINUSE" && attempt < retries) {
        console.error(`[BIM MCP] Port ${port} busy, retrying (${attempt}/${retries})...`);
        killProcessOnPort(port);
        execSync("ping -n 2 127.0.0.1 >nul", { timeout: 5000 });
      }
    }
  }
  console.error(`[BIM MCP] FATAL: Could not start WebSocket on port ${port} after ${retries} attempts.`);
  process.exit(1);
}

const wss = createWebSocketServer(WS_PORT);

wss.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[BIM MCP] Error: Port ${WS_PORT} in use. Attempting cleanup...`);
    killProcessOnPort(WS_PORT);
    return;
  }
  console.error('[BIM MCP] WebSocket server error:', error);
});


const server = new McpServer({
  name: "BIM",
  version: "1.0.0",
});

let modelIdMap: { [modelIds: string]: number[] } | null = null;
let fragments: FRAGS.SingleThreadedFragmentsModel;
let filePath: string;

// Directorio base para exportaciones (relativo al proyecto)
const EXPORTS_DIR = path.join(process.cwd(), "exports");

// Función helper para obtener ruta de exportación absoluta
function getExportPath(filename: string): string {
  // Crear directorio exports si no existe
  if (!fs.existsSync(EXPORTS_DIR)) {
    fs.mkdirSync(EXPORTS_DIR, { recursive: true });
  }
  
  // Si el filename ya es una ruta absoluta, usarla tal cual
  if (path.isAbsolute(filename)) {
    // Asegurar que el directorio padre existe
    const dir = path.dirname(filename);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return filename;
  }
  
  // Si es relativo, guardarlo en la carpeta exports
  return path.join(EXPORTS_DIR, filename);
}

// Helper centralizado para logging, envia salida a stderr y evita interferir con el protocolo MCP
function logInfo(...args: unknown[]): void {
  console.error(...args);
}

// Función helper para normalizar números a formato CSV (siempre punto decimal)
function normalizeNumberForCSV(value: any): string {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  
  // Si es un número, usar toLocaleString con formato inglés para asegurar punto decimal
  if (typeof value === 'number') {
    // Usar formato inglés (en-US) que siempre usa punto como separador decimal
    return value.toLocaleString('en-US', {
      useGrouping: false,
      maximumFractionDigits: 20
    });
  }
  
  // Si es un string, analizar si es numérico
  const stringValue = String(value).trim();
  
  // Si está vacío después de trim, retornar vacío
  if (stringValue === '') {
    return '';
  }
  
  // Intentar detectar si es un número con formato europeo (coma como decimal)
  // Patrón: número con coma decimal (ej: "15,5" o "1.234,56")
  const europeanNumberPattern = /^-?\d{1,3}(?:\.\d{3})*(?:,\d+)?$|^-?\d+,\d+$/;
  
  if (europeanNumberPattern.test(stringValue)) {
    // Es un número con formato europeo: reemplazar punto (miles) y coma (decimal)
    // Ejemplo: "1.234,56" -> "1234.56"
    return stringValue
      .replace(/\./g, '')  // Eliminar separadores de miles (puntos)
      .replace(',', '.');   // Convertir coma decimal a punto
  }
  
  // Si contiene solo una coma y parece ser un número decimal simple
  if (stringValue.includes(',') && !stringValue.includes('.')) {
    const commaCount = (stringValue.match(/,/g) || []).length;
    // Si hay solo una coma, probablemente es separador decimal
    if (commaCount === 1) {
      const parts = stringValue.split(',');
      // Si ambas partes son numéricas, es un decimal con coma
      if (parts.length === 2 && !isNaN(parseFloat(parts[0])) && !isNaN(parseFloat(parts[1]))) {
        return stringValue.replace(',', '.');
      }
    }
  }
  
  // Si es un número válido sin coma, retornarlo tal cual
  if (!isNaN(parseFloat(stringValue)) && isFinite(parseFloat(stringValue)) && !stringValue.includes(',')) {
    return stringValue;
  }
  
  // Si no es numérico o tiene formato complejo, retornar el valor original
  // (puede ser texto que contiene números, como "15,5 m²")
  return stringValue;
}

// Función helper para generar CSV de mediciones
function generateMeasurementsCSV(measurements: any): string {
  logInfo(`📋 [generateMeasurementsCSV] Iniciando generación de CSV...`);
  logInfo(`📋 [generateMeasurementsCSV] Estructura recibida:`, Object.keys(measurements));
  
  const csvRows: string[] = [];
  const headers = [
    'ModelId', 'LocalId', 'Name', 'Category',
    'Volume_Value', 'Volume_Unit', 'Volume_Source', 'Volume_Property',
    'Area_Value', 'Area_Unit', 'Area_Source', 'Area_Property',
    'Length_Value', 'Length_Unit', 'Length_Source', 'Length_Property',
    'Custom_Measurements'
  ];
  
  csvRows.push(headers.join(','));
  
  let totalRows = 0;
  for (const [modelId, elements] of Object.entries(measurements)) {
    const elementsArray = elements as any[];
    logInfo(`📋 [generateMeasurementsCSV] Modelo "${modelId}": ${elementsArray.length} elementos`);
    
    for (const element of elementsArray) {
      const row = [
        modelId,
        element.localId || '',
        `"${(element.name || '').replace(/"/g, '""')}"`,
        element.category || '',
        normalizeNumberForCSV(element.measurements?.volume?.value),
        element.measurements?.volume?.unit || '',
        element.measurements?.volume?.source || '',
        element.measurements?.volume?.property || '',
        normalizeNumberForCSV(element.measurements?.area?.value),
        element.measurements?.area?.unit || '',
        element.measurements?.area?.source || '',
        element.measurements?.area?.property || '',
        normalizeNumberForCSV(element.measurements?.length?.value),
        element.measurements?.length?.unit || '',
        element.measurements?.length?.source || '',
        element.measurements?.length?.property || '',
        `"${JSON.stringify(element.measurements?.custom || {}).replace(/"/g, '""')}"`
      ];
      csvRows.push(row.join(','));
      totalRows++;
    }
  }
  
  logInfo(`📋 [generateMeasurementsCSV] CSV generado: ${totalRows} filas de datos + 1 header`);
  return csvRows.join('\n');
}

// Función helper para generar CSV de descubrimiento de propiedades
function generateDiscoveryCSV(categoryMap: any, measurementMap: any): string {
  logInfo(`📋 [generateDiscoveryCSV] Generando CSV de descubrimiento...`);
  
  const csvRows: string[] = [];
  const headers = [
    'Category', 'Elements_Analyzed', 'PropertySet_Count', 'PropertySet_Name', 
    'Measurement_Type', 'Property_Name', 'Sample_Value', 'Frequency', 'Confidence'
  ];
  
  csvRows.push(headers.join(','));
  
  let totalRows = 0;
  for (const [category, categoryInfo] of Object.entries(categoryMap)) {
    const info = categoryInfo as any;
    
    if (info.measurementPropertySets && Object.keys(info.measurementPropertySets).length > 0) {
      // Hay propiedades de medición encontradas
      for (const [psetName, properties] of Object.entries(info.measurementPropertySets)) {
        const props = properties as any;
        for (const [propName, propInfo] of Object.entries(props)) {
          const prop = propInfo as any;
          const row = [
            category,
            info.elementsAnalyzed || 0,
            info.propertySetCount || 0,
            `"${psetName}"`,
            prop.measurementType || 'custom',
            `"${propName}"`,
            normalizeNumberForCSV(prop.sampleValue),
            normalizeNumberForCSV(prop.frequency || 1),
            prop.confidence || 'medium'
          ];
          csvRows.push(row.join(','));
          totalRows++;
        }
      }
    } else {
      // No hay propiedades de medición
      const row = [
        category,
        info.elementsAnalyzed || 0,
        info.propertySetCount || 0,
        'N/A',
        'N/A',
        'N/A',
        'N/A',
        0,
        'none'
      ];
      csvRows.push(row.join(','));
      totalRows++;
    }
  }
  
  logInfo(`📋 [generateDiscoveryCSV] CSV generado: ${totalRows} filas de datos + 1 header`);
  return csvRows.join('\n');
}

// Sistema de manejo de respuestas asincronas del cliente (Map para soportar concurrencia)
const pendingResponses = new Map<string, {
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  timeout: NodeJS.Timeout;
}>();

// Helper: espera una respuesta del WebSocket por tipo de comando
function waitForResponse(responseCommand: string, timeoutMs: number): Promise<any> {
  // Si ya hay una respuesta pendiente para este comando, cancelarla
  const existing = pendingResponses.get(responseCommand);
  if (existing) {
    clearTimeout(existing.timeout);
    existing.reject(new Error("Solicitud reemplazada por una nueva"));
    pendingResponses.delete(responseCommand);
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingResponses.delete(responseCommand);
      reject(new Error("Timeout esperando respuesta del visualizador"));
    }, timeoutMs);

    pendingResponses.set(responseCommand, { resolve, reject, timeout });
  });
}

// Manejar respuestas del cliente WebSocket
wss.on('connection', (ws) => {
  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message.toString());
      const pending = pendingResponses.get(data.command);
      if (pending) {
        clearTimeout(pending.timeout);
        pendingResponses.delete(data.command);
        pending.resolve(data.payload);
      }
    } catch (error) {
      logInfo("Error parsing WebSocket message:", error);
    }
  });
});

server.tool(
  "load-frags",
  "Loads a .frags file. Needs file-system server",
  {
    path: z.string().describe("Full path of the file to load with fragments."),
  },
  async ({ path }) => {
    try {
      if (!fs.existsSync(path)) {
        throw new Error(`El archivo no existe: ${path}`);
      }

      filePath = path;
      const file: Buffer = fs.readFileSync(path);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(file);
        }
      });

      return {
        content: [
          {
            type: "text",
            text: `Loaded and sent Frags from ${filePath}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error loading frags: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "load-ifc",
  "Carga un archivo .ifc, lo convierte a fragmentos y lo visualiza en el visor 3D. El IfcLoader del visualizador se encarga de la conversión automática.",
  {
    path: z.string().describe("Ruta completa del archivo .ifc a cargar"),
    modelId: z.string().optional().default("mcp").describe("ID único para el modelo (default: 'mcp')"),
  },
  async ({ path, modelId = "mcp" }) => {
    try {
      // Validar que hay clientes WebSocket conectados
      if (wss.clients.size === 0) {
        throw new Error("No hay visualizadores conectados. Asegúrate de que la aplicación web esté abierta en http://localhost:5173");
      }

      // Validar que el archivo existe y es .ifc
      if (!fs.existsSync(path)) {
        throw new Error(`El archivo no existe: ${path}`);
      }

      if (!path.toLowerCase().endsWith('.ifc')) {
        throw new Error(`El archivo debe tener extensión .ifc. Recibido: ${path}`);
      }

      // Leer el archivo IFC
      const fileBuffer: Buffer = fs.readFileSync(path);
      const fileSize = (fileBuffer.length / (1024 * 1024)).toFixed(2); // MB

      // Enviar comando con el archivo IFC al visualizador
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          // Enviar comando JSON primero indicando que viene un archivo IFC
          client.send(
            JSON.stringify({
              command: "loadIfc",
              payload: {
                modelId,
                fileName: path.split(/[\\/]/).pop(), // Nombre del archivo
                fileSize,
              },
            })
          );

          // Enviar el archivo IFC como ArrayBuffer
          // Esperamos un poco para que el comando JSON se procese primero
          setTimeout(() => {
            client.send(fileBuffer);
          }, 50);
        }
      });

      // Guardar la ruta para otras herramientas que la necesiten
      filePath = path;

      return {
        content: [
          {
            type: "text",
            text: `Archivo IFC cargado exitosamente\n\nArchivo: ${path.split(/[\\/]/).pop()}\nTamano: ${fileSize} MB\nEstado: Enviado al visualizador para conversion\n\nEl visualizador esta procesando el archivo IFC y convirtiendolo a fragmentos...\nEsto puede tomar unos segundos dependiendo del tamano del modelo.\n\nTip: Observa el visualizador web para ver el progreso de carga.`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al cargar archivo IFC: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "getModelIdMap",
  "Gets local Ids of elements based on a category",
  {
    category: z.string().describe("Category name. e.g.: IFCWALL"),
  },
  ({ category }) => {
    try {
      if (!filePath) {
        throw new Error("No hay modelo cargado. Usa load-frags o load-ifc primero.");
      }
      if (!fs.existsSync(filePath)) {
        throw new Error(`El archivo no existe: ${filePath}`);
      }

      const fileBuffer: Buffer = fs.readFileSync(filePath);
      fragments = new FRAGS.SingleThreadedFragmentsModel("mcp", new Uint8Array(fileBuffer));

      const items = fragments.getItemsOfCategories([new RegExp(category)]);
      const localIds = Object.values(items).flat();

      modelIdMap = { mcp: localIds };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(modelIdMap),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting model ID map: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "highlight",
  "Highlights the elements extracted from the localIds",
  {
    modelIdMap: z
      .record(z.array(z.number()))
      .describe("The localIds to highlight."),
  },
  ({ modelIdMap }) => {
    if (!modelIdMap) throw new Error("No local Ids retrieved yet");

    wss.clients.forEach((client: any) => {
      if (client.readyState === 1) {
        client.send(
          JSON.stringify({
            command: "highlight",
            payload: { modelIdMap },
          }),
        );
      }
    });

    return {
      content: [
        {
          type: "text",
          text: `Sent a request to highlight the elements.`,
        },
      ],
    };
  }
)

server.tool(
  "get-elements-info",
  "Obtiene información completa de elementos específicos: atributos directos, Property Sets y propiedades. Simple y directo como highlight.",
  {
    modelIdMap: z
      .record(z.array(z.number()))
      .describe("Mapa de modelos con sus localIds. Ejemplo: { 'mcp': [123, 456, 789] }"),
    formatPsets: z
      .boolean()
      .optional()
      .default(true)
      .describe("Si formatear los Property Sets a estructura legible (default: true)")
  },
  async ({ modelIdMap, formatPsets = true }) => {
    try {
      // Validar que hay clientes WebSocket conectados
      if (wss.clients.size === 0) {
        throw new Error("No hay visualizadores conectados. Asegúrate de que la aplicación web esté abierta en http://localhost:5173");
      }

      if (!modelIdMap) {
        throw new Error("No se proporcionaron localIds");
      }

      logInfo(` [get-elements-info] Solicitando información de elementos...`);
      logInfo(`   - Modelos: ${Object.keys(modelIdMap).join(', ')}`);
      
      // Enviar comando al visualizador para obtener información
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "getElementsInfo",
              payload: { modelIdMap, formatPsets },
            }),
          );
        }
      });

      // Esperar respuesta del cliente con timeout
      const response = await waitForResponse("elementsInfoResult", 10000);

      const { success, totalElements, elements, message } = response as any;

      if (!success) {
        return {
          content: [
            {
              type: "text",
              text: ` ${message}`,
            },
          ],
        };
      }

      // Generar resumen limpio y estadísticas
      let totalPsets = 0;
      let elementsWithPsets = 0;
      
      for (const [modelId, elementsList] of Object.entries(elements)) {
        const elementsArray = elementsList as any[];
        for (const element of elementsArray) {
          if (element.propertySets && Object.keys(element.propertySets).length > 0) {
            elementsWithPsets++;
            totalPsets += Object.keys(element.propertySets).length;
          }
        }
      }

      const summary = `Información de elementos obtenida exitosamente

Resumen:
- Total de elementos: ${totalElements}
- Modelos: ${Object.keys(elements).length}
- Elementos con Property Sets: ${elementsWithPsets}
- Total Property Sets encontrados: ${totalPsets}

Datos completos disponibles en formato JSON.`;

      return {
        content: [
          {
            type: "text",
            text: summary,
          },
          {
            type: "text",
            text: JSON.stringify(elements, null, 2),
          },
        ],
      };

    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al obtener informacion de elementos: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "export-elements-csv",
  "Exporta información completa de elementos específicos directamente a formato CSV. Similar a get-elements-info pero enfocado únicamente en exportación CSV.",
  {
    modelIdMap: z
      .record(z.array(z.number()))
      .describe("Mapa de modelos con sus localIds. Ejemplo: { 'mcp': [123, 456, 789] }"),
    outputPath: z
      .string()
      .optional()
      .default("elements_export.csv")
      .describe("Ruta del archivo CSV a crear (relativa a /exports/ o absoluta)"),
    formatPsets: z
      .boolean()
      .optional()
      .default(true)
      .describe("Si formatear los Property Sets a estructura legible (default: true)"),
    includeMetadata: z
      .boolean()
      .optional()
      .default(true)
      .describe("Si incluir metadatos adicionales como dimensiones y restricciones (default: true)")
  },
  async ({ modelIdMap, outputPath = "elements_export.csv", formatPsets = true, includeMetadata = true }) => {
    try {
      // Validar que hay clientes WebSocket conectados
      if (wss.clients.size === 0) {
        throw new Error("No hay visualizadores conectados. Asegúrate de que la aplicación web esté abierta en http://localhost:5173");
      }

      if (!modelIdMap) {
        throw new Error("No se proporcionaron localIds");
      }

      logInfo(` [export-elements-csv] Exportando elementos a CSV...`);
      logInfo(`   - Modelos: ${Object.keys(modelIdMap).join(', ')}`);
      logInfo(`   - Archivo: ${outputPath}`);
      
      // Primero obtener la información de los elementos
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "getElementsInfo",
              payload: { modelIdMap, formatPsets },
            }),
          );
        }
      });

      // Esperar respuesta del cliente con timeout
      const response = await waitForResponse("elementsInfoResult", 15000);

      const { success, totalElements, elements, message } = response as any;

      if (!success) {
        logInfo(` [export-elements-csv] Error del visualizador: ${message}`);
        return {
          content: [
            {
              type: "text",
              text: `Error al obtener informacion de elementos: ${message}`,
            },
          ],
        };
      }

      // Validar que se obtuvieron datos
      if (!elements || Object.keys(elements).length === 0) {
        logInfo(` [export-elements-csv] No se obtuvieron elementos del visualizador`);
        return {
          content: [
            {
              type: "text",
              text: `Error: No se obtuvieron elementos del visualizador. Verifica que el modelo este cargado y que los localIds sean validos.`,
            },
          ],
        };
      }

      logInfo(` [export-elements-csv] Datos recibidos: ${totalElements} elementos de ${Object.keys(elements).length} modelo(s)`);

      // Procesar elementos y convertir a formato CSV
      const csvRows: string[] = [];
      const headers = new Set<string>();
      const processedElements: any[] = [];

      // Procesar todos los elementos para determinar todas las columnas posibles
      for (const [modelId, elementsList] of Object.entries(elements)) {
        const elementsArray = elementsList as any[];
        logInfo(` [export-elements-csv] Procesando modelo "${modelId}": ${elementsArray.length} elementos`);
        
        for (const element of elementsArray) {
          try {
            const flatElement: any = {
              ModelId: modelId,
              LocalId: element.localId,
              Name: element.name || '',
              GlobalId: element.globalId || '',
              Category: element.category || '',
              ObjectType: element.objectType || ''
            };

            // Agregar Property Sets como columnas planas
            if (element.propertySets && includeMetadata) {
              let psetCount = 0;
              for (const [psetName, psetData] of Object.entries(element.propertySets)) {
                if (typeof psetData === 'object' && psetData !== null) {
                  for (const [propName, propValue] of Object.entries(psetData as any)) {
                    const columnName = `${psetName}_${propName}`;
                    flatElement[columnName] = propValue;
                    headers.add(columnName);
                    psetCount++;
                  }
                }
              }
              if (psetCount > 0) {
                logInfo(`    Elemento ${element.localId}: ${psetCount} propiedades de Property Sets agregadas`);
              }
            }

            // Agregar headers básicos
            Object.keys(flatElement).forEach(key => headers.add(key));
            processedElements.push(flatElement);
          } catch (error) {
            logInfo(` [export-elements-csv] Error procesando elemento ${element.localId}:`, error);
            // Continuar con el siguiente elemento
          }
        }
      }

      // Validar que se procesaron elementos
      if (processedElements.length === 0) {
        logInfo(` [export-elements-csv] No se procesaron elementos correctamente`);
        return {
          content: [
            {
              type: "text",
              text: `Error: No se procesaron elementos correctamente. Verifica que los elementos tengan datos validos.`,
            },
          ],
        };
      }

      logInfo(` [export-elements-csv] Elementos procesados: ${processedElements.length}, Columnas: ${headers.size}`);

      // Crear header CSV
      const headerArray = Array.from(headers).sort();
      csvRows.push(headerArray.join(','));

      // Crear filas de datos
      for (const element of processedElements) {
        const row = headerArray.map(header => {
          const value = element[header];
          if (value === undefined || value === null) return '';
          
          // Normalizar números primero (convertir coma a punto)
          const normalizedValue = normalizeNumberForCSV(value);
          
          // Escapar comillas y comas en el valor
          const stringValue = String(normalizedValue);
          if (stringValue.includes(',') || stringValue.includes('"') || stringValue.includes('\n')) {
            return `"${stringValue.replace(/"/g, '""')}"`;
          }
          return stringValue;
        });
        csvRows.push(row.join(','));
      }

      const csvContent = csvRows.join('\n');

      // Determinar ruta final del archivo usando la función helper existente
      const finalPath = getExportPath(outputPath);

      // Escribir archivo CSV
      try {
        fs.writeFileSync(finalPath, csvContent, 'utf-8');
        logInfo(` [export-elements-csv] Archivo CSV guardado: ${finalPath}`);
      } catch (error) {
        logInfo(` [export-elements-csv] Error escribiendo archivo:`, error);
        throw new Error(`Error escribiendo archivo CSV: ${error instanceof Error ? error.message : 'Error desconocido'}`);
      }

      // Generar estadísticas
      let totalPsets = 0;
      let elementsWithPsets = 0;
      
      for (const element of processedElements) {
        const psetKeys = Object.keys(element).filter(key => key.includes('_') && !['ModelId', 'LocalId'].includes(key));
        if (psetKeys.length > 0) {
          elementsWithPsets++;
          totalPsets += psetKeys.length;
        }
      }

      const summary = `Exportacion CSV completada exitosamente

Estadisticas:
- Total de elementos exportados: ${totalElements}
- Modelos procesados: ${Object.keys(elements).length}
- Elementos con Property Sets: ${elementsWithPsets}
- Total de propiedades exportadas: ${headerArray.length}
- Columnas en CSV: ${headerArray.length}

Archivo guardado en:
${finalPath}

Tip: El archivo CSV incluye todas las propiedades como columnas separadas para facil analisis en Excel o herramientas similares.`;

      return {
        content: [
          {
            type: "text",
            text: summary,
          },
        ],
      };

    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al exportar elementos a CSV: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

// server.tool(
//   "test-property-sets",
//   "🧪 Herramienta de diagnóstico: Verifica si un modelo cargado tiene Property Sets. Útil para diagnosticar problemas con búsquedas en Psets.",
//   {
//     modelId: z.string().optional().default("mcp").describe("ID del modelo a probar (default: 'mcp')"),
//     sampleSize: z.number().optional().default(5).describe("Número de elementos de muestra a analizar (default: 5)")
//   },
//   async ({ modelId = "mcp", sampleSize = 5 }) => {
//     try {
//       // Validar que hay clientes WebSocket conectados
//       if (wss.clients.size === 0) {
//         throw new Error("No hay visualizadores conectados. Asegúrate de que la aplicación web esté abierta en http://localhost:5173");
//       }

//       console.log(`\n [SERVER] Iniciando test de Property Sets para modelo: ${modelId}`);
//       console.log(`   - Tamaño de muestra: ${sampleSize} elementos`);
      
//       // Enviar comando al visualizador para ejecutar el test
//       wss.clients.forEach((client: any) => {
//         if (client.readyState === 1) {
//           client.send(
//             JSON.stringify({
//               command: "testPropertySets",
//               payload: { modelId, sampleSize },
//             }),
//           );
//         }
//       });

//       return {
//         content: [
//           {
//             type: "text",
//             text: ` Test de Property Sets iniciado para modelo "${modelId}"\n\n Configuración:\n- Modelo: ${modelId}\n- Muestra: ${sampleSize} elementos\n\n Abre la consola del navegador (F12) para ver los resultados detallados del test.\n\n Este test te mostrará:\n✓ Cuántos elementos tienen Property Sets\n✓ Qué tipos de Property Sets contiene el modelo\n✓ Ejemplos de propiedades y sus valores\n\n Si no ves Property Sets:\n1. El modelo puede no contener Psets\n2. El modelo puede ser un .frags sin metadata completa\n3. Los archivos IFC nativos suelen tener más Psets que .frags`,
//           },
//         ],
//       };
//     } catch (error) {
//       return {
//         content: [
//           {
//             type: "text",
//             text: ` Error al ejecutar test: ${error instanceof Error ? error.message : 'Error desconocido'}`,
//           },
//         ],
//       };
//     }
//   }
// )


// Esquema de atributo reutilizable
const attributeSchema = z.object({
  name: z.string().describe("Nombre del atributo a buscar (ej: 'Name', 'NominalValue')"),
  value: z.union([z.string(), z.boolean(), z.number()]).optional().describe("Valor del atributo (opcional)")
});

// Esquema de relacion plano con 3 niveles de profundidad (suficiente para Property Sets)
// Nivel 3 (mas interno): sin mas relaciones
const querySchemaL3 = z.object({
  categories: z.array(z.string()).optional().describe("Categorias IFC del elemento"),
  attributes: z.array(attributeSchema).optional().describe("Criterios de atributos"),
});

// Nivel 2: puede contener una relacion mas
const querySchemaL2 = z.object({
  categories: z.array(z.string()).optional().describe("Categorias IFC del elemento"),
  attributes: z.array(attributeSchema).optional().describe("Criterios de atributos"),
  relation: z.object({
    name: z.string().describe("Nombre de la relacion IFC (ej: 'HasProperties')"),
    query: querySchemaL3
  }).optional().describe("Relacion anidada"),
});

// Nivel 1 (top): usado en la definicion del tool
const relationQuerySchema = z.object({
  categories: z.array(z.string()).optional().describe("Categorias IFC del elemento relacionado"),
  attributes: z.array(attributeSchema).optional().describe("Criterios de atributos"),
  relation: z.object({
    name: z.string().describe("Nombre de la relacion IFC (ej: 'HasProperties', 'IsDefinedBy')"),
    query: querySchemaL2
  }).optional().describe("Relacion anidada (util para Property Sets)"),
});

server.tool(
  "fast-find-elements",
  "Busqueda rapida de elementos usando ItemsFinder. Soporta busqueda por categoria, atributos directos y Property Sets con relaciones anidadas (IsDefinedBy -> HasProperties). Usa 'relation' para buscar en Psets.",
  {
    queryName: z.string().describe("Nombre único para la consulta que se va a crear en ItemsFinder"),
    categories: z.array(z.string()).optional().describe("Array de categorías IFC a buscar (ej: ['WALL', 'DOOR', 'WINDOW']). Usa regex internamente."),
    attributes: z.array(z.object({
      name: z.string().describe("Nombre del atributo a buscar"),
      value: z.union([z.string(), z.boolean(), z.number()]).optional().describe("Valor del atributo (opcional)")
    })).optional().describe("Array de criterios de atributos directos del elemento"),
    relation: z.object({
      name: z.string().describe("Nombre de la relación IFC (ej: 'IsDefinedBy' para Psets, 'ContainedInStructure' para jerarquía)"),
      query: relationQuerySchema
    }).optional().describe("Criterios de relación para búsquedas jerárquicas o en Property Sets"),
    execute: z.boolean().optional().default(true).describe("Si ejecutar y resaltar la consulta inmediatamente después de crearla")
  },
  async ({ queryName, categories, attributes, relation, execute = true }) => {
    try {
      // Validar que hay clientes WebSocket conectados
      if (wss.clients.size === 0) {
        throw new Error("No hay visualizadores conectados. Asegúrate de que la aplicación web esté abierta en http://localhost:5173");
      }
      // Función recursiva para procesar queries anidados
      const processQuery = (query: any): any => {
        const result: any = {};

        // Procesar categorías
        if (query.categories && query.categories.length > 0) {
          result.categories = query.categories.map((cat: string) => `/${cat}/i`);
        }

        // Procesar atributos
        if (query.attributes && query.attributes.length > 0) {
          result.attributes = {
            queries: query.attributes.map((attr: any) => {
              const attrQuery: any = {
                name: `/${attr.name}/i`
              };
              if (attr.value !== undefined) {
                // Si el valor es string, crear regex; si no, usar el valor directo
                if (typeof attr.value === 'string') {
                  attrQuery.value = `/${attr.value}/i`;
                } else {
                  attrQuery.value = attr.value;
                }
              }
              return attrQuery;
            })
          };
        }

        // Procesar relación recursivamente
        if (query.relation) {
          result.relation = {
            name: query.relation.name,
            query: processQuery(query.relation.query)
          };
        }

        return result;
      };

      // Construir los parámetros de la consulta
      const queryParams: any[] = [{}];

      // Agregar categorías principales
      if (categories && categories.length > 0) {
        queryParams[0].categories = categories.map(cat => `/${cat}/i`);
      }

      // Agregar atributos principales
      if (attributes && attributes.length > 0) {
        queryParams[0].attributes = {
          queries: attributes.map(attr => {
            const attrQuery: any = {
              name: `/${attr.name}/i`
            };
            if (attr.value !== undefined) {
              if (typeof attr.value === 'string') {
                attrQuery.value = `/${attr.value}/i`;
              } else {
                attrQuery.value = attr.value;
              }
            }
            return attrQuery;
          })
        };
      }

      // Agregar relación (puede ser anidada para Property Sets)
      if (relation) {
        queryParams[0].relation = {
          name: relation.name,
          query: processQuery(relation.query)
        };
      }

      // Enviar comando para crear la consulta en el visualizador
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "createQuery",
              payload: { queryName, queryParams },
            }),
          );
        }
      });

      let executionResult = null;

      // Si se debe ejecutar inmediatamente
      if (execute) {
        // Esperar un poco para que la consulta se cree
        await new Promise(resolve => setTimeout(resolve, 100));
        
        // Enviar comando para ejecutar la consulta
        wss.clients.forEach((client: any) => {
          if (client.readyState === 1) {
            client.send(
              JSON.stringify({
                command: "executeQuery",
                payload: { queryName, highlightResults: true },
              }),
            );
          }
        });

        executionResult = "Consulta ejecutada y elementos resaltados en el visualizador";
      }

      // Determinar el tipo de búsqueda para el resumen
      let searchType = "Simple";
      if (relation) {
        if (relation.query.relation) {
          searchType = "Property Set (Pset) con relaciones anidadas";
        } else {
          searchType = "Relacional";
        }
      }

      const summary = ` Consulta ItemsFinder creada exitosamente:\n\n Detalles de la consulta:\n- Nombre: "${queryName}"\n- Tipo de búsqueda: ${searchType}\n- Categorías: ${categories ? categories.join(', ') : 'Todas'}\n- Atributos directos: ${attributes ? attributes.length : 0}\n- Relación principal: ${relation ? relation.name : 'Ninguna'}\n- Relaciones anidadas: ${relation?.query?.relation ? '✅ Sí (Property Set)' : 'No'}\n- Estado: ${execute ? ' Ejecutada y elementos resaltados' : ' Guardada sin ejecutar'}\n\n🔧 La consulta ha sido creada en el componente ItemsFinder del visualizador y puede ser reutilizada.\n\n Parámetros de la consulta:`;

      return {
        content: [
          {
            type: "text",
            text: summary,
          },
          {
            type: "text",
            text: JSON.stringify({ queryName, queryParams, executed: execute, executionResult }, null, 2),
          },
        ],
      };

    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al crear consulta ItemsFinder: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "execute-query",
  "Ejecuta una consulta previamente creada con ItemsFinder y opcionalmente resalta los resultados en el visualizador.",
  {
    queryName: z.string().describe("Nombre de la consulta a ejecutar"),
    highlightResults: z.boolean().optional().default(true).describe("Si resaltar los elementos encontrados en el visualizador")
  },
  async ({ queryName, highlightResults = true }) => {
    try {
      // Enviar comando para ejecutar la consulta
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "executeQuery",
              payload: { queryName, highlightResults },
            }),
          );
        }
      });

      return {
        content: [
          {
            type: "text",
            text: ` Consulta "${queryName}" ejecutada exitosamente.\n${highlightResults ? ' Los elementos encontrados han sido resaltados en el visualizador.' : ' Resultados procesados sin resaltar.'}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al ejecutar consulta: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "list-queries",
  "Lista todas las consultas creadas en ItemsFinder disponibles en el visualizador.",
  {},
  async () => {
    try {
      // Enviar comando para listar consultas
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "listQueries",
              payload: {},
            }),
          );
        }
      });

      return {
        content: [
          {
            type: "text",
            text: ` Solicitando lista de consultas al visualizador...\n\nLas consultas disponibles se mostrarán en la consola del navegador.\n\nTip: Usa esta herramienta para ver qué consultas están disponibles antes de ejecutarlas.`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al listar consultas: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "delete-query",
  "Elimina una consulta previamente creada en ItemsFinder.",
  {
    queryName: z.string().describe("Nombre de la consulta a eliminar")
  },
  async ({ queryName }) => {
    try {
      // Enviar comando para eliminar la consulta
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "deleteQuery",
              payload: { queryName },
            }),
          );
        }
      });

      return {
        content: [
          {
            type: "text",
            text: ` Consulta "${queryName}" eliminada del ItemsFinder.`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al eliminar consulta: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "export-queries",
  "Exporta todas las consultas de ItemsFinder a formato JSON para guardarlas o reutilizarlas.",
  {},
  async () => {
    try {
      // Enviar comando para exportar consultas
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "exportQueries",
              payload: {},
            }),
          );
        }
      });

      return {
        content: [
          {
            type: "text",
            text: ` Exportando consultas del ItemsFinder...\n\nLos datos exportados se mostrarán en la consola del navegador.\n\n Tip: Puedes guardar estos datos y luego importarlos con 'import-queries' para restaurar tus consultas.`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al exportar consultas: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "import-queries",
  "Importa consultas previamente exportadas de ItemsFinder desde un JSON.",
  {
    data: z.record(z.unknown()).describe("Datos JSON de las consultas exportadas previamente")
  },
  async ({ data }) => {
    try {
      // Enviar comando para importar consultas
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "importQueries",
              payload: { data },
            }),
          );
        }
      });

      return {
        content: [
          {
            type: "text",
            text: ` Consultas importadas exitosamente al ItemsFinder.\n\n Ahora puedes ejecutar las consultas importadas usando 'execute-query'.`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al importar consultas: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)


server.tool(
  "get-elements-measurements",
  "Extrae mediciones completas (volumen, area, longitud) de elementos BIM especificos. Optimizado para modelos grandes con procesamiento por lotes.",
  {
    modelIdMap: z
      .record(z.array(z.number()))
      .describe("Mapa de modelos con sus localIds. Ejemplo: { 'mcp': [123, 456, 789] }"),
    measurementTypes: z
      .array(z.enum(["volume", "area", "length", "all"]))
      .optional()
      .default(["all"])
      .describe("Tipos de mediciones a extraer (default: ['all'])"),
    includeCustom: z
      .boolean()
      .optional()
      .default(true)
      .describe("Incluir mediciones personalizadas de Property Sets (default: true)"),
    outputFormat: z
      .enum(["detailed", "summary", "csv"])
      .optional()
      .default("detailed")
      .describe("Formato de salida (default: 'detailed')"),
    batchSize: z
      .number()
      .optional()
      .default(100)
      .describe("Tamano de lote para procesamiento - optimizacion (default: 100)"),
    exportPath: z
      .string()
      .optional()
      .describe("Ruta para exportar CSV (solo si outputFormat es 'csv')")
  },
  async ({ 
    modelIdMap, 
    measurementTypes = ["all"], 
    includeCustom = true, 
    outputFormat = "detailed",
    batchSize = 100,
    exportPath
  }) => {
    try {
      // Validar que hay clientes WebSocket conectados
      if (wss.clients.size === 0) {
        throw new Error("No hay visualizadores conectados. Asegurate de que la aplicacion web este abierta en http://localhost:5173");
      }

      if (!modelIdMap) {
        throw new Error("No se proporcionaron localIds");
      }

      logInfo(` [get-elements-measurements] Iniciando extraccion de mediciones...`);
      logInfo(`   - Modelos: ${Object.keys(modelIdMap).join(', ')}`);
      logInfo(`   - Tipos: ${measurementTypes.join(', ')}`);
      logInfo(`   - Formato: ${outputFormat}`);
      logInfo(`   - Lote: ${batchSize} elementos`);
      
      // Enviar comando al visualizador para obtener mediciones
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "getElementsMeasurements",
              payload: { 
                modelIdMap, 
                measurementTypes, 
                includeCustom, 
                batchSize 
              },
            }),
          );
        }
      });

      // Esperar respuesta del cliente con timeout extendido para modelos grandes
      const response = await waitForResponse("elementsMeasurementsResult", 30000);

      const { success, totalElements, measurements, summary, processingTime, message } = response as any;

      if (!success) {
        logInfo(` [get-elements-measurements] Error del visualizador: ${message}`);
        return {
          content: [
            {
              type: "text",
              text: `Error al obtener mediciones: ${message}`,
            },
          ],
        };
      }

      logInfo(` [get-elements-measurements] Procesado: ${totalElements} elementos en ${processingTime}`);
      logInfo(` [get-elements-measurements] Formato solicitado: ${outputFormat}`);
      logInfo(` [get-elements-measurements] ExportPath: ${exportPath || 'default'}`);

      // Procesar según el formato de salida
      if (outputFormat === "csv") {
        logInfo(` [get-elements-measurements] Generando CSV...`);
        // Generar CSV
        const csvContent = generateMeasurementsCSV(measurements);
        const finalPath = getExportPath(exportPath || "measurements_export.csv");
        logInfo(` [get-elements-measurements] Ruta final: ${finalPath}`);
        
        try {
          fs.writeFileSync(finalPath, csvContent, 'utf-8');
          logInfo(` [get-elements-measurements] CSV guardado: ${finalPath}`);
        } catch (error) {
          throw new Error(`Error escribiendo archivo CSV: ${error instanceof Error ? error.message : 'Error desconocido'}`);
        }

        return {
          content: [
            {
              type: "text",
              text: `Mediciones extraidas y exportadas a CSV exitosamente

Estadisticas:
- Total de elementos procesados: ${totalElements}
- Elementos con mediciones: ${summary.elementsWithMeasurements}
- Tiempo de procesamiento: ${processingTime}
- Volumen total: ${summary.totalVolume || 'N/A'} m³
- Area total: ${summary.totalArea || 'N/A'} m²
- Longitud total: ${summary.totalLength || 'N/A'} m

Archivo guardado en: ${finalPath}`,
            },
          ],
        };
      } else if (outputFormat === "summary") {
        // Formato resumen
        return {
          content: [
            {
              type: "text",
              text: `Resumen de mediciones extraidas

Estadisticas generales:
- Total de elementos: ${totalElements}
- Elementos con mediciones: ${summary.elementsWithMeasurements}
- Tiempo de procesamiento: ${processingTime}

Totales por tipo:
- Volumen total: ${summary.totalVolume || 'N/A'} m³
- Area total: ${summary.totalArea || 'N/A'} m²
- Longitud total: ${summary.totalLength || 'N/A'} m

Para ver detalles completos, usa outputFormat: "detailed"`,
            },
          ],
        };
      } else {
        // Formato detallado (default)
        return {
          content: [
            {
              type: "text",
              text: `Mediciones extraidas exitosamente

Estadisticas:
- Total de elementos: ${totalElements}
- Elementos con mediciones: ${summary.elementsWithMeasurements}
- Tiempo de procesamiento: ${processingTime}

Resumen de totales:
- Volumen: ${summary.totalVolume || 'N/A'} m³
- Area: ${summary.totalArea || 'N/A'} m²
- Longitud: ${summary.totalLength || 'N/A'} m

Datos completos disponibles en formato JSON.`,
            },
            {
              type: "text",
              text: JSON.stringify(measurements, null, 2),
            },
          ],
        };
      }

    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al extraer mediciones: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "discover-measurement-properties",
  "Explora el modelo para descubrir en que Property Sets se encuentran las propiedades de medicion (Volume, Area, Length) por categoria de elemento. Analiza un elemento de muestra por categoria.",
  {
    modelId: z
      .string()
      .optional()
      .default("mcp")
      .describe("ID del modelo a analizar (default: 'mcp')"),
    categories: z
      .array(z.string())
      .optional()
      .describe("Categorias especificas a analizar (opcional, si no se especifica analiza todas las disponibles)"),
    sampleSize: z
      .number()
      .optional()
      .default(3)
      .describe("Numero de elementos por categoria a analizar (default: 3)"),
    outputFormat: z
      .enum(["detailed", "summary", "csv"])
      .optional()
      .default("detailed")
      .describe("Formato de salida (default: 'detailed')"),
    exportPath: z
      .string()
      .optional()
      .describe("Ruta para exportar CSV (solo si outputFormat es 'csv')")
  },
  async ({ 
    modelId = "mcp", 
    categories, 
    sampleSize = 3, 
    outputFormat = "detailed",
    exportPath
  }) => {
    try {
      // Validar que hay clientes WebSocket conectados
      if (wss.clients.size === 0) {
        throw new Error("No hay visualizadores conectados. Asegurate de que la aplicacion web este abierta en http://localhost:5173");
      }

      logInfo(` [discover-measurement-properties] Iniciando exploracion de propiedades...`);
      logInfo(`   - Modelo: ${modelId}`);
      logInfo(`   - Categorias: ${categories ? categories.join(', ') : 'Todas disponibles'}`);
      logInfo(`   - Muestra por categoria: ${sampleSize}`);
      logInfo(`   - Formato: ${outputFormat}`);
      
      // Enviar comando al visualizador para descubrir propiedades
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "discoverMeasurementProperties",
              payload: { 
                modelId, 
                categories, 
                sampleSize 
              },
            }),
          );
        }
      });

      // Esperar respuesta del cliente con timeout
      const response = await waitForResponse("discoveryResult", 20000);

      const { success, totalCategories, categoryMap, measurementMap, processingTime, message } = response as any;

      if (!success) {
        logInfo(` [discover-measurement-properties] Error del visualizador: ${message}`);
        return {
          content: [
            {
              type: "text",
              text: `Error al explorar propiedades: ${message}`,
            },
          ],
        };
      }

      logInfo(` [discover-measurement-properties] Exploracion completa: ${totalCategories} categorias en ${processingTime}`);

      // Procesar según el formato de salida
      if (outputFormat === "csv") {
        // Generar CSV con el mapeo de propiedades
        const csvContent = generateDiscoveryCSV(categoryMap, measurementMap);
        const finalPath = getExportPath(exportPath || "measurement_properties_discovery.csv");
        
        try {
          fs.writeFileSync(finalPath, csvContent, 'utf-8');
          logInfo(` [discover-measurement-properties] CSV guardado: ${finalPath}`);
        } catch (error) {
          throw new Error(`Error escribiendo archivo CSV: ${error instanceof Error ? error.message : 'Error desconocido'}`);
        }

        return {
          content: [
            {
              type: "text",
              text: `Exploracion de propiedades completada y exportada a CSV

Estadisticas:
- Total de categorias analizadas: ${totalCategories}
- Tiempo de procesamiento: ${processingTime}

Archivo guardado en: ${finalPath}

El CSV contiene el mapeo completo de donde se encuentran las propiedades de medicion por categoria.`,
            },
          ],
        };
      } else if (outputFormat === "summary") {
        // Formato resumen
        let summaryText = `Exploracion de propiedades de medicion completada

Estadisticas:
- Categorias analizadas: ${totalCategories}
- Tiempo de procesamiento: ${processingTime}

Resumen de propiedades encontradas:`;

        for (const [category, info] of Object.entries(categoryMap as any)) {
          const categoryInfo = info as any;
          summaryText += `\n\n ${category}:`;
          summaryText += `\n  - Elementos analizados: ${categoryInfo.elementsAnalyzed}`;
          summaryText += `\n  - Property Sets encontrados: ${categoryInfo.propertySetCount}`;
          if (categoryInfo.measurementProperties && categoryInfo.measurementProperties.length > 0) {
            summaryText += `\n  - Propiedades de medicion: ${categoryInfo.measurementProperties.join(', ')}`;
          } else {
            summaryText += `\n  - Propiedades de medicion: Ninguna encontrada`;
          }
        }

        return {
          content: [
            {
              type: "text",
              text: summaryText,
            },
          ],
        };
      } else {
        // Formato detallado (default)
        return {
          content: [
            {
              type: "text",
              text: `Exploracion de propiedades completada exitosamente

Estadisticas:
- Total de categorias: ${totalCategories}
- Tiempo de procesamiento: ${processingTime}

Datos completos del mapeo de propiedades disponibles en formato JSON.`,
            },
            {
              type: "text",
              text: JSON.stringify({ categoryMap, measurementMap }, null, 2),
            },
          ],
        };
      }

    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al explorar propiedades: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

server.tool(
  "get-selected-elements",
  "Obtiene los IDs de los elementos actualmente seleccionados o resaltados en el visualizador. Opcionalmente puede exportar los datos a un archivo CSV.",
  {
    exportToCsv: z.boolean().optional().default(false).describe("Si exportar los elementos a un archivo CSV"),
    outputPath: z.string().optional().describe("Ruta donde guardar el archivo CSV (solo si exportToCsv es true). Por defecto se guarda en el directorio actual como 'selected_elements.csv'"),
    includeAttributes: z.boolean().optional().default(false).describe("Si incluir atributos adicionales de los elementos en el CSV (requiere que el modelo esté cargado como .frags)")
  },
  async ({ exportToCsv = false, outputPath = "selected_elements.csv", includeAttributes = false }) => {
    try {
      // Validar que hay clientes WebSocket conectados
      if (wss.clients.size === 0) {
        throw new Error("No hay visualizadores conectados. Asegúrate de que la aplicación web esté abierta en http://localhost:5173");
      }

      // Solicitar elementos seleccionados al cliente
      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(
            JSON.stringify({
              command: "getSelectedElements",
              payload: {},
            }),
          );
        }
      });

      // Esperar respuesta del cliente con timeout
      const response = await waitForResponse("selectedElementsResult", 5000);

      const { success, totalElements, models, message } = response as any;

      if (!success || totalElements === 0) {
        return {
          content: [
            {
              type: "text",
              text: `ℹ ${message}\n\n Tip: Selecciona elementos en el visualizador haciendo clic en ellos o usa herramientas como 'fast-find-elements' para resaltarlos.`,
            },
          ],
        };
      }

      // Generar resumen de elementos
      let summary = ` Elementos seleccionados obtenidos exitosamente\n\n Resumen:\n- Total de elementos: ${totalElements}\n- Modelos: ${Object.keys(models).length}\n\n Desglose por modelo:`;

      for (const [modelId, ids] of Object.entries(models as { [key: string]: number[] })) {
        summary += `\n- Modelo "${modelId}": ${ids.length} elementos`;
      }

      // Si se solicita exportar a CSV
      if (exportToCsv) {
        let csvContent = "ModelID,LocalID";
        
        // Si se deben incluir atributos, agregar columnas
        if (includeAttributes && filePath) {
          csvContent += ",Name,GlobalId,Category,ObjectType\n";
          
          // Cargar el modelo si es necesario
          if (!fragments) {
            const fileBuffer: Buffer = fs.readFileSync(filePath);
            fragments = new FRAGS.SingleThreadedFragmentsModel("mcp", new Uint8Array(fileBuffer));
          }

          // Generar filas con atributos
          for (const [modelId, ids] of Object.entries(models as { [key: string]: number[] })) {
            for (const localId of ids) {
              try {
                const itemsData = await fragments.getItemsData([localId], {
                  attributes: ["Name", "GlobalId", "ObjectType"],
                  attributesDefault: true
                });
                
                const itemData = itemsData[0];
                
                const name = ((itemData?.Name as any)?.value || "").replace(/,/g, ";");
                const globalId = (itemData?.GlobalId as any)?.value || "";
                const category = itemData?.type || "";
                const objectType = ((itemData?.ObjectType as any)?.value || "").replace(/,/g, ";");
                
                csvContent += `${modelId},${localId},"${name}",${globalId},${category},"${objectType}"\n`;
              } catch (error) {
                // Si falla obtener atributos de un elemento, solo incluir IDs
                csvContent += `${modelId},${localId},,,"Error al obtener atributos"\n`;
              }
            }
          }
        } else {
          // CSV simple solo con IDs
          csvContent += "\n";
          for (const [modelId, ids] of Object.entries(models as { [key: string]: number[] })) {
            for (const localId of ids) {
              csvContent += `${modelId},${localId}\n`;
            }
          }
        }

        // Obtener ruta absoluta para el archivo CSV usando la función helper
        const absolutePath = getExportPath(outputPath);
        
        // Guardar archivo CSV
        fs.writeFileSync(absolutePath, csvContent, 'utf-8');
        
        summary += `\n\n Archivo CSV generado exitosamente`;
        summary += `\n Ubicación: ${absolutePath}`;
        summary += `\n Columnas: ${includeAttributes ? "ModelID, LocalID, Name, GlobalId, Category, ObjectType" : "ModelID, LocalID"}`;
      }

      // Generar vista previa de los primeros elementos
      summary += `\n\n Vista previa (primeros 10 elementos):`;
      let count = 0;
      for (const [modelId, ids] of Object.entries(models as { [key: string]: number[] })) {
        for (const localId of ids) {
          if (count >= 10) break;
          summary += `\n  - Modelo: ${modelId}, ID: ${localId}`;
          count++;
        }
        if (count >= 10) break;
      }

      if (totalElements > 10) {
        summary += `\n  ... y ${totalElements - 10} elementos más`;
      }

      return {
        content: [
          {
            type: "text",
            text: summary,
          },
          {
            type: "text",
            text: `\n Datos completos en JSON:\n${JSON.stringify(models, null, 2)}`,
          },
        ],
      };

    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error al obtener elementos seleccionados: ${error instanceof Error ? error.message : 'Error desconocido'}`,
          },
        ],
      };
    }
  }
)

// ============================================
// BC3 Tools
// ============================================

server.tool(
  "import-bc3",
  "Imports and parses a BC3 (FIEBDC) budget file and loads it into the viewer. The BC3 tree becomes available for binding to IFC elements.",
  {
    path: z.string().describe("Full path to the BC3 file."),
  },
  async ({ path: bc3Path }) => {
    try {
      if (!fs.existsSync(bc3Path)) {
        throw new Error(`File not found: ${bc3Path}`);
      }

      const fileBuffer = fs.readFileSync(bc3Path);
      const content = fileBuffer.toString("utf-8");

      // Send to viewer for parsing and display
      const responsePromise = waitForResponse("importBC3Result", 15000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "importBC3",
            payload: { content },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success
            ? `BC3 imported successfully.\nVersion: ${result.version}\nConcepts: ${result.totalConcepts}\nMeasurements: ${result.totalMeasurements}\nRoot: ${result.rootCode}`
            : `Error importing BC3: ${result.message}`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error importing BC3: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "get-bc3-tree",
  "Returns the hierarchical tree structure of the currently loaded BC3 budget. Use this to explore chapters, items, and measurement lines.",
  {
    depth: z.number().optional().default(99).describe("Maximum depth to return (default: full tree)."),
  },
  async ({ depth }) => {
    try {
      const connectedClients = [...wss.clients].filter((c: any) => c.readyState === 1);
      if (connectedClients.length === 0) {
        return {
          content: [{ type: "text", text: "No viewer connected. Open http://localhost:5173 in a browser first." }],
          isError: true,
        };
      }

      const responsePromise = waitForResponse("bc3TreeResult", 15000);

      for (const client of connectedClients) {
        client.send(JSON.stringify({
          command: "getBC3Tree",
          payload: { depth },
        }));
      }

      const result = await responsePromise;

      if (!result.success) {
        return {
          content: [{ type: "text", text: `BC3 tree error: ${result.message}` }],
          isError: true,
        };
      }

      // Stringify inside try to catch non-serializable values (BigInt, circular refs, etc.)
      let treeJson: string;
      try {
        treeJson = JSON.stringify(result.tree, null, 2);
      } catch (serErr) {
        const msg = serErr instanceof Error ? serErr.message : String(serErr);
        console.error(`[get-bc3-tree] JSON.stringify failed: ${msg}`);
        return {
          content: [{ type: "text", text: `BC3 tree serialization failed on server: ${msg}` }],
          isError: true,
        };
      }

      return {
        content: [{
          type: "text",
          text: treeJson,
        }],
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[get-bc3-tree] ${msg}`);
      return {
        content: [{ type: "text", text: `Error getting BC3 tree: ${msg}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-budget-summary",
  "Returns an aggregated budget summary from the loaded BC3: total cost, cost per chapter with percentages, measurement counts, and BC3-to-IFC binding coverage. Useful for understanding the budget at a glance.",
  {
    depth: z.number().optional().default(2).describe("Depth of detail (default: 2 = chapters)."),
  },
  async ({ depth }) => {
    try {
      const responsePromise = waitForResponse("budgetSummaryResult", 10000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "getBudgetSummary",
            payload: { depth },
          }));
        }
      });

      const result = await responsePromise;

      if (!result.success) {
        return { content: [{ type: "text", text: `No BC3 loaded: ${result.message}` }] };
      }

      // Format as readable text so the LLM doesn't have to guess field names
      const { rootCode, totalConcepts, totalMeasurements, totalBound, total, coveragePercent, chapters } = result;
      const chapterLines = (chapters || []).map((c: any) =>
        `  - ${c.code}: ${c.summary} (cost: ${c.cost}, units: ${c.units}, percentage: ${c.percentage}%, measurements: ${c.measurementCount}, bound: ${c.boundCount})`
      ).join("\n");

      const summaryText = `Budget Summary: ${rootCode}
Total cost: ${total}
Total concepts: ${totalConcepts}
Total measurements: ${totalMeasurements}
Total bound: ${totalBound}
Coverage: ${coveragePercent}%
Chapters:
${chapterLines}`;

      return {
        content: [
          { type: "text", text: summaryText },
          { type: "text", text: JSON.stringify(result, null, 2) },
        ],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error getting budget summary: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

// ============================================
// BC3 Binding Tools
// ============================================

server.tool(
  "bind-bc3-measurement",
  "Binds a BC3 measurement line to IFC model elements. The measurement line is identified by its ID (format: 'conceptCode:index').",
  {
    measurementId: z.string().describe("BC3 measurement ID (e.g., '01.01:0')."),
    modelIdMap: z.record(z.array(z.number())).describe("Map of modelId to array of local IFC element IDs."),
  },
  async ({ measurementId, modelIdMap }) => {
    try {
      const responsePromise = waitForResponse("bindBC3Result", 10000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "bindBC3",
            payload: { measurementId, modelIdMap },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success
            ? `Binding created: measurement "${measurementId}" → ${JSON.stringify(modelIdMap)}`
            : `Binding failed: ${result.message}`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error creating binding: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "get-bc3-bindings",
  "Lists all current BC3-to-IFC bindings.",
  {},
  async () => {
    try {
      const responsePromise = waitForResponse("bc3BindingsResult", 10000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({ command: "getBC3Bindings", payload: {} }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success
            ? `${result.total} bindings:\n${JSON.stringify(result.bindings, null, 2)}`
            : "No bindings found",
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error getting bindings: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "unbind-bc3-measurement",
  "Removes a BC3-to-IFC binding by measurement ID.",
  {
    measurementId: z.string().describe("BC3 measurement ID to unbind."),
  },
  async ({ measurementId }) => {
    try {
      const responsePromise = waitForResponse("unbindBC3Result", 10000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "unbindBC3",
            payload: { measurementId },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success
            ? `Binding removed: "${measurementId}"`
            : `Binding not found: "${measurementId}"`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error removing binding: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

// ============================================
// IFC Editing Tools
// ============================================

server.tool(
  "modify-property-value",
  "Modifies an existing IFC property value. Works on PropertySet properties and direct element attributes. This enables real-time IFC editing via web-ifc WASM, without Python/IfcOpenShell.",
  {
    modelId: z.string().optional().default("mcp").describe("Model ID (default: 'mcp')."),
    expressId: z.number().describe("Express ID of the entity containing the property (can be the PSet or the element)."),
    propertyName: z.string().describe("Name of the property to modify."),
    newValue: z.union([z.string(), z.number(), z.boolean()]).describe("New value for the property."),
  },
  async ({ modelId, expressId, propertyName, newValue }) => {
    try {
      const responsePromise = waitForResponse("modifyPropertyResult", 15000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "modifyProperty",
            payload: { modelId, expressId, propertyName, newValue },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success
            ? result.message
            : `Error: ${result.message}`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error modifying property: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "add-property",
  "Adds a new property to an existing IFC PropertySet.",
  {
    modelId: z.string().optional().default("mcp").describe("Model ID."),
    psetExpressId: z.number().describe("Express ID of the PropertySet to add the property to."),
    name: z.string().describe("Name of the new property."),
    value: z.union([z.string(), z.number(), z.boolean()]).describe("Value of the new property."),
    valueType: z.string().optional().default("IfcText").describe("IFC value type (e.g., IfcText, IfcReal, IfcInteger, IfcBoolean)."),
  },
  async ({ modelId, psetExpressId, name, value, valueType }) => {
    try {
      const responsePromise = waitForResponse("addPropertyResult", 15000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "addProperty",
            payload: { modelId, psetExpressId, name, value, valueType },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success ? result.message : `Error: ${result.message}`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error adding property: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "remove-property",
  "Removes a property from an IFC PropertySet.",
  {
    modelId: z.string().optional().default("mcp").describe("Model ID."),
    psetExpressId: z.number().describe("Express ID of the PropertySet."),
    propertyExpressId: z.number().describe("Express ID of the property to remove."),
  },
  async ({ modelId, psetExpressId, propertyExpressId }) => {
    try {
      const responsePromise = waitForResponse("removePropertyResult", 15000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "removeProperty",
            payload: { modelId, psetExpressId, propertyExpressId },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success ? result.message : `Error: ${result.message}`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error removing property: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "create-property-set",
  "Creates a new IFC PropertySet on an element with custom properties.",
  {
    modelId: z.string().optional().default("mcp").describe("Model ID."),
    elementExpressId: z.number().describe("Express ID of the IFC element to attach the PropertySet to."),
    psetName: z.string().describe("Name of the new PropertySet."),
    properties: z.array(z.object({
      name: z.string().describe("Property name."),
      value: z.union([z.string(), z.number(), z.boolean()]).describe("Property value."),
    })).describe("Array of properties to include in the new PropertySet."),
  },
  async ({ modelId, elementExpressId, psetName, properties }) => {
    try {
      const responsePromise = waitForResponse("createPropertySetResult", 15000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "createPropertySet",
            payload: { modelId, elementExpressId, psetName, properties },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success ? result.message : `Error: ${result.message}`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error creating PropertySet: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "delete-ifc-entity",
  "Deletes an IFC entity by its Express ID. Use with caution — this permanently removes the entity from the model.",
  {
    modelId: z.string().optional().default("mcp").describe("Model ID."),
    expressId: z.number().describe("Express ID of the entity to delete."),
  },
  async ({ modelId, expressId }) => {
    try {
      const responsePromise = waitForResponse("deleteEntityResult", 15000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "deleteEntity",
            payload: { modelId, expressId },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success ? result.message : `Error: ${result.message}`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error deleting entity: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "save-ifc",
  "Saves the modified IFC model to a file. All edits made via modify-property-value, add-property, create-property-set, etc. are persisted to the output file.",
  {
    modelId: z.string().optional().default("mcp").describe("Model ID."),
    outputPath: z.string().describe("Full path where the modified IFC file will be saved."),
  },
  async ({ modelId, outputPath }) => {
    try {
      const responsePromise = waitForResponse("saveIfcResult", 30000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "saveIfc",
            payload: { modelId },
          }));
        }
      });

      const result = await responsePromise;

      if (!result.success) {
        return { content: [{ type: "text", text: `Error: ${result.message}` }] };
      }

      // Wait for the binary data
      const binaryPromise = new Promise<Uint8Array>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Timeout waiting for IFC binary data")), 30000);

        const handler = (ws: any) => {
          ws.once('message', (data: any) => {
            clearTimeout(timeout);
            if (data instanceof Buffer) {
              resolve(new Uint8Array(data));
            } else {
              reject(new Error("Expected binary data"));
            }
          });
        };

        wss.clients.forEach(handler);
      });

      const ifcBuffer = await binaryPromise;

      // Ensure output directory exists
      const dir = path.dirname(outputPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      fs.writeFileSync(outputPath, ifcBuffer);

      return {
        content: [{
          type: "text",
          text: `IFC saved successfully.\nPath: ${outputPath}\nSize: ${(ifcBuffer.byteLength / 1024 / 1024).toFixed(2)} MB`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error saving IFC: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

server.tool(
  "write-bc3-binding-to-ifc",
  "Writes a BC3 binding as a custom PropertySet ('BC3_Binding') on an IFC element. This embeds the budget reference directly in the IFC model for downstream use.",
  {
    modelId: z.string().optional().default("mcp").describe("Model ID."),
    measurementId: z.string().describe("BC3 measurement ID (e.g., '01.01:0')."),
    elementExpressId: z.number().describe("Express ID of the IFC element."),
    conceptCode: z.string().describe("BC3 concept code."),
    conceptSummary: z.string().optional().default("").describe("BC3 concept summary."),
    unit: z.string().optional().default("").describe("Unit of measurement."),
    partial: z.number().optional().default(0).describe("Computed partial measurement value."),
    comment: z.string().optional().default("").describe("Measurement line comment."),
  },
  async ({ modelId, measurementId, elementExpressId, conceptCode, conceptSummary, unit, partial, comment }) => {
    try {
      const responsePromise = waitForResponse("writeBC3BindingResult", 15000);

      wss.clients.forEach((client: any) => {
        if (client.readyState === 1) {
          client.send(JSON.stringify({
            command: "writeBC3Binding",
            payload: {
              modelId,
              measurementId,
              elementExpressId,
              bc3Data: { conceptCode, conceptSummary, unit, partial, comment },
            },
          }));
        }
      });

      const result = await responsePromise;

      return {
        content: [{
          type: "text",
          text: result.success
            ? `BC3 binding written to IFC: "${measurementId}" → element ${elementExpressId} (PSet: BC3_Binding)`
            : `Error: ${result.message}`,
        }],
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: `Error writing BC3 binding to IFC: ${error instanceof Error ? error.message : "Unknown error"}`,
        }],
      };
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);

// --- Graceful shutdown handlers ---
function gracefulShutdown(signal: string): void {
  console.error(`[BIM MCP] Received ${signal}, shutting down gracefully...`);

  // Close all WebSocket connections
  wss.clients.forEach((client: any) => {
    try { client.terminate(); } catch {}
  });

  // Close the WebSocket server
  wss.close(() => {
    console.error("[BIM MCP] WebSocket server closed.");
    process.exit(0);
  });

  // Force exit after 3 seconds if graceful close hangs
  setTimeout(() => {
    console.error("[BIM MCP] Forced exit after timeout.");
    process.exit(0);
  }, 3000);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("exit", () => {
  try { wss.close(); } catch {}
});
