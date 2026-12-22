import type {
  AnalysisRequest,
  CudaDownloadFinished,
  ModelInstallFinished,
  ModelInstallRequest,
  AnalysisResult,
  AnalysisStatus,
  Annotation,
  AnnotationInput,
  EnrichedDetection,
  DetectionFilter,
  EnrichedSpeciesSummary,
  RunSpeciesAggregation,
  HourlyDetections,
  Location,
  InstalledModel,
  AvailableModel,
  AppSettings,
  CatalogStats,
  SourceScanResult,
  RunWithStats,
  SpeciesList,
  EnrichedSpeciesListEntry,
  SpeciesFetchRequest,
  BirdaConfigPayload,
  BirdaSpeciesResponse,
  GpuCapabilities,
  BirdaCheckResponse,
  ModelRemovedResult,
  ModelInstalledResult,
  ModelManifest,
  ModelInstallProgress,
  CudaStatus,
  CudaDownloadProgress,
  CudaDownloadResult,
  DatabaseHealthResult,
  ClearDatabaseResult,
} from '$shared/types';

declare global {
  interface Window {
    birda: {
      invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
      on: (channel: string, callback: (...args: unknown[]) => void) => () => void;
    };
  }
}

// Analysis
export function startAnalysis(request: AnalysisRequest): Promise<AnalysisResult> {
  return window.birda.invoke('birda:analyze', request) as Promise<AnalysisResult>;
}

export function getAnalysisStatus(): Promise<AnalysisStatus> {
  return window.birda.invoke('birda:analysis-status') as Promise<AnalysisStatus>;
}

/** Returns a function that removes this listener. */
export function onAnalysisStatusChanged(callback: (status: AnalysisStatus) => void): () => void {
  return window.birda.on('birda:analysis-status-changed', (status) => {
    callback(status as AnalysisStatus);
  });
}

export function cancelAnalysis(): Promise<boolean> {
  return window.birda.invoke('birda:cancel-analysis') as Promise<boolean>;
}

/** Returns a function that removes this listener. */
export function onAnalysisProgress(callback: (envelope: unknown) => void): () => void {
  return window.birda.on('birda:analysis-progress', callback);
}

// Catalog
export function getRuns(): Promise<RunWithStats[]> {
  return window.birda.invoke('catalog:get-runs') as Promise<RunWithStats[]>;
}

export function deleteRun(id: number): Promise<void> {
  return window.birda.invoke('catalog:delete-run', id) as Promise<void>;
}

/** Sets the zone a run's file name timestamps are read in; returns how many files were recomputed. */
export function setRunTimezone(runId: number, timezone: string): Promise<number> {
  return window.birda.invoke('catalog:set-run-timezone', runId, timezone) as Promise<number>;
}

export function getDetections(filter: DetectionFilter): Promise<{ detections: EnrichedDetection[]; total: number }> {
  return window.birda.invoke('catalog:get-detections', filter) as Promise<{
    detections: EnrichedDetection[];
    total: number;
  }>;
}

export function getRunSpecies(filter: DetectionFilter): Promise<RunSpeciesAggregation[]> {
  return window.birda.invoke('catalog:get-run-species', filter) as Promise<RunSpeciesAggregation[]>;
}

export function getHourlyDetections(filter: DetectionFilter): Promise<HourlyDetections> {
  return window.birda.invoke('catalog:get-hourly-detections', filter) as Promise<HourlyDetections>;
}

export function searchSpecies(query: string): Promise<EnrichedSpeciesSummary[]> {
  return window.birda.invoke('catalog:search-species', query) as Promise<EnrichedSpeciesSummary[]>;
}

export function getSpeciesLocations(
  scientificName: string,
): Promise<
  { location_id: number; latitude: number; longitude: number; name: string | null; detection_count: number }[]
> {
  return window.birda.invoke('catalog:species-locations', scientificName) as Promise<
    { location_id: number; latitude: number; longitude: number; name: string | null; detection_count: number }[]
  >;
}

export function getLocations(): Promise<Location[]> {
  return window.birda.invoke('catalog:get-locations') as Promise<Location[]>;
}

export function getLocationsWithCounts(): Promise<(Location & { detection_count: number; species_count: number })[]> {
  return window.birda.invoke('catalog:get-locations-with-counts') as Promise<
    (Location & { detection_count: number; species_count: number })[]
  >;
}

export function getCatalogStats(): Promise<CatalogStats> {
  return window.birda.invoke('catalog:stats') as Promise<CatalogStats>;
}

// Database maintenance
export function clearDatabase(): Promise<ClearDatabaseResult> {
  return window.birda.invoke('catalog:clear-database') as Promise<ClearDatabaseResult>;
}

export function checkDatabaseHealth(): Promise<DatabaseHealthResult> {
  return window.birda.invoke('catalog:db-health') as Promise<DatabaseHealthResult>;
}

export function optimizeDatabase(): Promise<void> {
  return window.birda.invoke('catalog:db-optimize') as Promise<void>;
}

export function vacuumDatabase(): Promise<void> {
  return window.birda.invoke('catalog:db-vacuum') as Promise<void>;
}

// Models
export function listModels(): Promise<InstalledModel[]> {
  return window.birda.invoke('birda:models-list') as Promise<InstalledModel[]>;
}

export function listAvailableModels(): Promise<AvailableModel[]> {
  return window.birda.invoke('birda:models-available') as Promise<AvailableModel[]>;
}

export function getModelManifest(id: string): Promise<ModelManifest> {
  return window.birda.invoke('birda:models-manifest', id) as Promise<ModelManifest>;
}

/** Slugs of the regions of a model that cover a point, best first, by birda's own rule. None means the global model. */
export function lookUpRegions(id: string, lat: number, lon: number): Promise<string[]> {
  return window.birda.invoke('birda:models-region-lookup', id, lat, lon) as Promise<string[]>;
}

/** The text of a document in a model's manifest, by its sha256. */
export function getModelDocument(id: string, sha256: string): Promise<string> {
  return window.birda.invoke('birda:models-document', id, sha256) as Promise<string>;
}

/** Installs a model. agreedDocuments holds the keys (see agreementKeys) of the documents the user agreed to. */
export function installModel(request: ModelInstallRequest, agreedDocuments: string[]): Promise<ModelInstalledResult> {
  return window.birda.invoke('birda:models-install', request, agreedDocuments) as Promise<ModelInstalledResult>;
}

/** The model install in flight, if any, whichever window started it. */
export function getModelInstallStatus(): Promise<ModelInstallRequest | null> {
  return window.birda.invoke('birda:models-install-status') as Promise<ModelInstallRequest | null>;
}

/** Returns a function that removes this listener. */
export function onModelInstallFinished(callback: (finished: ModelInstallFinished) => void): () => void {
  return window.birda.on('birda:models-install-finished', (finished) => {
    callback(finished as ModelInstallFinished);
  });
}

export function cancelInstall(): Promise<boolean> {
  return window.birda.invoke('birda:models-install-cancel') as Promise<boolean>;
}

export function setDefaultModel(modelId: string): Promise<void> {
  return window.birda.invoke('birda:models-set-default', modelId) as Promise<void>;
}

export function removeModel(modelId: string): Promise<ModelRemovedResult> {
  return window.birda.invoke('birda:models-remove', modelId) as Promise<ModelRemovedResult>;
}

// Settings
export function getSettings(): Promise<AppSettings> {
  return window.birda.invoke('app:get-settings') as Promise<AppSettings>;
}

export function setSettings(settings: Partial<AppSettings>): Promise<AppSettings> {
  return window.birda.invoke('app:set-settings', settings) as Promise<AppSettings>;
}

export function checkBirda(): Promise<BirdaCheckResponse> {
  return window.birda.invoke('app:check-birda') as Promise<BirdaCheckResponse>;
}

export function getBirdaConfig(): Promise<BirdaConfigPayload> {
  return window.birda.invoke('birda:config-show') as Promise<BirdaConfigPayload>;
}

// GPU detection
export function detectGpuCapabilities(): Promise<GpuCapabilities> {
  return window.birda.invoke('gpu:detect-capabilities') as Promise<GpuCapabilities>;
}

// CUDA library management
export function checkCudaStatus(): Promise<CudaStatus> {
  return window.birda.invoke('cuda:check-status') as Promise<CudaStatus>;
}

export function getCudaDownloadSize(version: string): Promise<number> {
  return window.birda.invoke('cuda:get-download-size', version) as Promise<number>;
}

export function downloadCudaLibs(version: string): Promise<CudaDownloadResult> {
  return window.birda.invoke('cuda:download', version) as Promise<CudaDownloadResult>;
}

export function cancelCudaDownload(): Promise<boolean> {
  return window.birda.invoke('cuda:cancel-download') as Promise<boolean>;
}

export function removeCudaLibs(): Promise<void> {
  return window.birda.invoke('cuda:remove') as Promise<void>;
}

/** Returns a function that removes this listener. */
export function onCudaDownloadFinished(callback: (finished: CudaDownloadFinished) => void): () => void {
  return window.birda.on('cuda:download-finished', (finished) => {
    callback(finished as CudaDownloadFinished);
  });
}

/** Returns a function that removes this listener. */
export function onCudaDownloadProgress(callback: (progress: CudaDownloadProgress) => void): () => void {
  return window.birda.on('cuda:download-progress', callback as (...args: unknown[]) => void);
}

// File system
export function openFileDialog(): Promise<string | null> {
  return window.birda.invoke('fs:open-file-dialog') as Promise<string | null>;
}

export function openExecutableDialog(): Promise<string | null> {
  return window.birda.invoke('fs:open-executable-dialog') as Promise<string | null>;
}

export function openFolderDialog(defaultPath?: string): Promise<string | null> {
  return window.birda.invoke('fs:open-folder-dialog', defaultPath) as Promise<string | null>;
}

export function openInExplorer(folderPath: string): Promise<void> {
  return window.birda.invoke('fs:open-in-explorer', folderPath) as Promise<void>;
}

export function scanSource(sourcePath: string): Promise<SourceScanResult> {
  return window.birda.invoke('fs:scan-source', sourcePath) as Promise<SourceScanResult>;
}

export function readCoordinates(folderPath: string): Promise<{ latitude: number; longitude: number } | null> {
  return window.birda.invoke('fs:read-coordinates', folderPath) as Promise<{
    latitude: number;
    longitude: number;
  } | null>;
}

// Log
/** Returns a function that removes this listener. */
export function onLog(callback: (entry: { level: string; source: string; message: string }) => void): () => void {
  return window.birda.on('app:log', callback as (...args: unknown[]) => void);
}

// Clip extraction
export function extractClip(
  detectionId: number,
  sourceFile: string,
  startTime: number,
  endTime: number,
  outputDir: string,
): Promise<string> {
  return window.birda.invoke(
    'birda:extract-clip',
    detectionId,
    sourceFile,
    startTime,
    endTime,
    outputDir,
  ) as Promise<string>;
}

// Labels
export function getAvailableLanguages(): Promise<{ code: string; name: string }[]> {
  return window.birda.invoke('labels:available-languages') as Promise<{ code: string; name: string }[]>;
}

export function searchByCommonName(query: string): Promise<string[]> {
  return window.birda.invoke('labels:search-by-common-name', query) as Promise<string[]>;
}

export function resolveAllLabels(scientificNames: string[]): Promise<Record<string, string>> {
  return window.birda.invoke('labels:resolve-all', scientificNames) as Promise<Record<string, string>>;
}

/**
 * The installed models were listed again and the species names loaded with them,
 * at start and after anything that can change either. Returns a function that
 * removes this listener.
 */
export function onModelsChanged(callback: (models: InstalledModel[]) => void): () => void {
  return window.birda.on('birda:models-changed', (models) => {
    callback(models as InstalledModel[]);
  });
}

// Model install progress
/** Returns a function that removes this listener. */
export function onModelInstallProgress(callback: (progress: ModelInstallProgress) => void): () => void {
  return window.birda.on('birda:models-install-progress', callback as unknown as (...args: unknown[]) => void);
}

// Menu events
/** Returns a function that removes this listener. */
export function onSetupWizard(callback: () => void): () => void {
  return window.birda.on('menu:setup-wizard', callback);
}

// Region export
export function exportRegionAsWav(wavBytes: Uint8Array, defaultName?: string): Promise<string | null> {
  return window.birda.invoke('clip:export-region', wavBytes, defaultName) as Promise<string | null>;
}

// Licenses
export function getLicenses(): Promise<string | null> {
  return window.birda.invoke('app:get-licenses') as Promise<string | null>;
}

/** Returns a function that removes this listener. */
export function onShowLicenses(callback: () => void): () => void {
  return window.birda.on('menu:show-licenses', callback);
}

// Species Lists
export function fetchSpeciesList(request: SpeciesFetchRequest): Promise<BirdaSpeciesResponse> {
  return window.birda.invoke('species:fetch', request) as Promise<BirdaSpeciesResponse>;
}

export function saveSpeciesList(name: string, response: BirdaSpeciesResponse): Promise<SpeciesList> {
  return window.birda.invoke('species:save-list', name, response) as Promise<SpeciesList>;
}

export function createCustomSpeciesList(
  name: string,
  scientificNames: string[],
  description?: string,
): Promise<SpeciesList> {
  return window.birda.invoke('species:create-custom-list', name, scientificNames, description) as Promise<SpeciesList>;
}

export function getSpeciesLists(): Promise<SpeciesList[]> {
  return window.birda.invoke('species:get-lists') as Promise<SpeciesList[]>;
}

export function getSpeciesListEntries(listId: number): Promise<EnrichedSpeciesListEntry[]> {
  return window.birda.invoke('species:get-entries', listId) as Promise<EnrichedSpeciesListEntry[]>;
}

export function deleteSpeciesListById(id: number): Promise<void> {
  return window.birda.invoke('species:delete-list', id) as Promise<void>;
}

// Spectrogram cache
export function saveSpectrogram(clipPath: string, freqMax: number, height: number, dataUrl: string): Promise<string> {
  return window.birda.invoke('clip:save-spectrogram', clipPath, freqMax, height, dataUrl) as Promise<string>;
}

// Annotations
export function listAnnotations(audioFileId: number): Promise<Annotation[]> {
  return window.birda.invoke('annotations:list', audioFileId) as Promise<Annotation[]>;
}

export function upsertAnnotation(input: AnnotationInput): Promise<Annotation> {
  return window.birda.invoke('annotations:upsert', input) as Promise<Annotation>;
}

export function deleteAnnotation(id: number): Promise<void> {
  return window.birda.invoke('annotations:delete', id) as Promise<void>;
}

export function resolveAnnotationFile(filePath: string, runId: number | null): Promise<number | null> {
  return window.birda.invoke('annotations:resolve-file', filePath, runId) as Promise<number | null>;
}

// System
export function getSystemLocale(): Promise<string> {
  return window.birda.invoke('system:get-locale') as Promise<string>;
}

export function getAppVersion(): Promise<string> {
  return window.birda.invoke('app:get-version') as Promise<string>;
}

export function getDataPath(): Promise<string> {
  return window.birda.invoke('app:get-data-path') as Promise<string>;
}
