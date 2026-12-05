export type Language = 'it' | 'en';

export interface ProductionStepTranslation {
  id: 1 | 2 | 3 | 4 | 5;
  title: string;
  subtitle: string;
  description: string;
}

export interface SampleCadPromptTranslation {
  title: string;
  prompt: string;
}

export interface TranslationDictionary {
  common: {
    languageCode: string;
    languageName: string;
    switchLanguageTooltip: string;
    clientRole: string;
    makerRole: string;
    piecesSingular: string;
    piecesPlural: string;
    close: string;
    cancel: string;
    save: string;
  };
  nav: {
    home: string;
    showcase2d: string;
    requests: string;
    activity: string;
    escrowRoom: string;
    signIn: string;
    signOut: string;
  };
  invoices: {
    title: string;
    subtitle: string;
    totalDocuments: string;
    colReceiptDate: string;
    colMakerRegime: string;
    colPlatformFee: string;
    colTotalPaid: string;
    colDocument: string;
    orderPrefix: string;
    vatBadge: string;
    hobbyistBadge: string;
    businessRegimeNote: string;
    hobbyistRegimeNote: string;
    vatLabel: string;
    paidEscrow: string;
    downloadPdf: string;
    pdfReadyAlert: string;
  };
  priceCalculator: {
    title: string;
    badge: string;
    subtitle: string;
    selectMaterial: string;
    infillDensity: string;
    infillLow: string;
    infillRecommended: string;
    infillSolid: string;
    boundingBoxDimensions: string;
    totalSolidVolume: string;
    productionBreakdownTitle: string;
    calculating: string;
    filamentLabel: string;
    machineTimeLabel: string;
    hoursSuffix: string;
    startupFeeLabel: string;
    makerShareLabel: string;
    platformFeeLabel: string;
    finalPriceLabel: string;
    acceptAndPayEscrow: string;
    orderStartedAlert: string;
  };
  productionTracker: {
    title: string;
    subtitle: string;
    simulateStep: string;
    currentStagePrefix: string;
    ofSteps: string;
    printTimeLabel: string;
    startLabel: string;
    estimatedEndLabel: string;
    escrowReleasedTitle: string;
    escrowReleasedSubtitle: string;
    releasingFunds: string;
    confirmAndRelease: string;
    steps: ProductionStepTranslation[];
  };
  fileUploader: {
    unsupportedFormatAlert: string;
    missingFileAlert: string;
    missingConsentsAlert: string;
    consentErrorAlert: string;
    title: string;
    badge: string;
    subtitle: string;
    readyForValidation: string;
    dropzoneTextPrefix: string;
    dropzoneBrowse: string;
    acceptedFormats: string;
    mandatoryDeclarationsTitle: string;
    checkbox1Prefix: string;
    checkbox1Terms: string;
    checkbox1And: string;
    checkbox1Privacy: string;
    checkbox2Prefix: string;
    checkbox2Bold: string;
    checkbox2Suffix: string;
    checkbox3Prefix: string;
    checkbox3Bold: string;
    checkbox3Suffix: string;
    auditRecordedPrefix: string;
    auditDatePrefix: string;
    auditBadgeSaved: string;
    submittingConsents: string;
    submitConsents: string;
  };
  textToCad: {
    badge: string;
    headingLine1: string;
    headingLine2: string;
    subtitlePrefix: string;
    subtitleSkill: string;
    subtitleSuffix: string;
    promptPlaceholder: string;
    generating: string;
    generateModel: string;
    quickExamples: string;
    loadingTitle: string;
    loadingSteps: string[];
    errorTitle: string;
    retryPrompt: string;
    downloadStlTooltip: string;
    downloadStl: string;
    viewerControlsHint: string;
    viewerWatertightBadge: string;
    generatedModelBadge: string;
    generatedModelSubtitlePrefix: string;
    generatedModelSubtitleSkill: string;
    dimensionsXyz: string;
    solidVolume: string;
    estimatedMass: string;
    recommendedMaterial: string;
    printCostEstimate: string;
    machineTime: string;
    publishToBoard: string;
    editPrompt: string;
    defaultError: string;
    samplePrompts: SampleCadPromptTranslation[];
  };
  makerMap: {
    searchPlaceholder: string;
    searchButton: string;
    allMaterials: string;
    searchRadiusLabel: string;
    yourLocation: string;
    spatialEngine: string;
    makersFoundPrefix: string;
    kmAwaySuffix: string;
    reviewsSuffix: string;
    completionRateLabel: string;
    machineRateLabel: string;
    perHourSuffix: string;
    availableMaterials: string;
    quoteRequestedAlertPrefix: string;
    quoteRequestedAlertSuffix: string;
    requestQuoteCta: string;
  };
  smartMatching: {
    title: string;
    badge: string;
    subtitle: string;
    tabRanking: string;
    tabRouting: string;
    overbookingPrefix: string;
    overbookingSuffix: string;
    eligibleMakersSuffix: string;
    bestMatch: string;
    finalMatchScore: string;
    factorProximity: string;
    factorRating: string;
    factorCompletion: string;
    factorQueue: string;
    routingTitle: string;
    routingDesc: string;
    simulateTimeoutCta: string;
    auditTrailTitle: string;
    cascadeLog1: string;
    cascadeLog2: string;
    cascadeLog3: string;
    cascadeLog4: string;
  };
  visionQa: {
    missingPhotosAlert: string;
    title: string;
    badge: string;
    subtitle: string;
    loadPassingPhotos: string;
    loadDefectivePhotos: string;
    photo1Badge: string;
    photo1Title: string;
    photo1Desc: string;
    photo2Badge: string;
    photo2Title: string;
    photo2Desc: string;
    takeOrUploadPhoto: string;
    qaApprovedTitle: string;
    qaRejectedTitle: string;
    confidenceScoreLabel: string;
    minThreshold: string;
    defectsDetectedLabel: string;
    defectAlertSent: string;
    defectDelamDesc: string;
    defectStringingDesc: string;
    defectSummaryFail: string;
    defectSummaryPass: string;
    scanningVision: string;
    validateWithAi: string;
    simulateDefect: string;
    shipmentConfirmedAlert: string;
    confirmAndShip: string;
  };
  threeViewer: {
    parseErrorAlert: string;
    title: string;
    badge: string;
    noFileSelected: string;
    fdmTooltip: string;
    fdmActive: string;
    fdmInactive: string;
    boundingBox: string;
    resetScaleTooltip: string;
    uploadButton: string;
    dropHintTitle: string;
    dropHintSubtitle: string;
    processingMesh: string;
    scaleLabel: string;
    filamentLabel: string;
    volumeLabel: string;
    trianglesLabel: string;
    colors: Record<string, string>;
    boxHeightPrefix: string;
    boxDepthPrefix: string;
  };
}

export const TRANSLATIONS: Record<Language, TranslationDictionary> = {
  it: {
    common: {
      languageCode: 'IT',
      languageName: 'Italiano',
      switchLanguageTooltip: "Clicca per passare all'Inglese / Click for English",
      clientRole: 'CLIENTE',
      makerRole: 'MAKER',
      piecesSingular: 'pezzo',
      piecesPlural: 'pezzi',
      close: 'Chiudi',
      cancel: 'Annulla',
      save: 'Salva',
    },
    nav: {
      home: 'HOME',
      showcase2d: 'VETRINA 2D',
      requests: 'RICHIESTE',
      activity: 'ATTIVITÀ',
      escrowRoom: 'ESCROW ROOM',
      signIn: 'Accedi',
      signOut: 'Disconnetti Account',
    },
    invoices: {
      title: 'Cruscotto Fiscale & Ricevute Ordini',
      subtitle: 'Gestione automatizzata Stripe Tax: Hobbisti (Prestazione occasionale) e Professionisti (Fattura P.IVA)',
      totalDocuments: 'Totale Documenti',
      colReceiptDate: 'N. RICEVUTA / DATA',
      colMakerRegime: 'MAKER E REGIME',
      colPlatformFee: 'FEE PIATTAFORMA (15%)',
      colTotalPaid: 'TOTALE PAGATO',
      colDocument: 'DOCUMENTO',
      orderPrefix: 'Ordine',
      vatBadge: 'P.IVA',
      hobbyistBadge: 'Hobbista',
      businessRegimeNote: 'Fattura Professionale con Partita IVA (Aliquota ordinaria 22%)',
      hobbyistRegimeNote: 'Prestazione Occasionale non soggetta ad IVA (art. 67 DPR 917/86 · Maker Hobbista)',
      vatLabel: 'IVA 22%',
      paidEscrow: 'Pagato con Escrow',
      downloadPdf: 'Scarica PDF',
      pdfReadyAlert: 'Download PDF della ricevuta {receipt} generato.',
    },
    priceCalculator: {
      title: 'Motore di Preventivazione 3D Matematico',
      badge: 'Validato Lato Server',
      subtitle: 'Formula algoritmica basata su volume effettivo, densità infill, tempo macchina e markup di avvio',
      selectMaterial: 'Seleziona Materiale:',
      infillDensity: 'Densità di Infill (Riempimento interno):',
      infillLow: '10% (Leggero/Eco)',
      infillRecommended: '20% (Consigliato FDM)',
      infillSolid: '100% (Solido)',
      boundingBoxDimensions: 'Dimensioni Bounding Box:',
      totalSolidVolume: 'Volume Solido Totale:',
      productionBreakdownTitle: 'Dettaglio Costi di Produzione',
      calculating: 'Calcolo in corso...',
      filamentLabel: 'Filamento ({grams}g di {material}):',
      machineTimeLabel: 'Tempo macchina stimato ({hours} ore @ €3.50/h):',
      hoursSuffix: 'ore',
      startupFeeLabel: 'Avvio macchina & pulizia piatto:',
      makerShareLabel: 'Spettanza Maker (85%):',
      platformFeeLabel: 'Fee Intermediazione Piattaforma & Garanzia Escrow (15%):',
      finalPriceLabel: 'Prezzo Finale Trasparente:',
      acceptAndPayEscrow: 'Accetta Preventivo & Paga con Escrow',
      orderStartedAlert: 'Ordine avviato con successo! Importo €{total} bloccato in Escrow.',
    },
    productionTracker: {
      title: 'Tracker di Produzione dal Vivo',
      subtitle: "Stato dell'ordine sincronizzato in tempo reale con il Maker locale",
      simulateStep: 'Simula Step:',
      currentStagePrefix: 'Fase Attuale: Step',
      ofSteps: 'di',
      printTimeLabel: 'Tempo Stampa:',
      startLabel: 'Inizio: 11:30',
      estimatedEndLabel: 'Fine stimata: 18:00',
      escrowReleasedTitle: 'Fondi Escrow Rilasciati con Successo!',
      escrowReleasedSubtitle: '€{makerAmount} accreditati al Maker (15% platform fee trattenuta)',
      releasingFunds: 'Rilascio fondi in corso...',
      confirmAndRelease: 'Conferma Ricezione & Sblocca Escrow (€{total})',
      steps: [
        {
          id: 1,
          title: 'Approvato',
          subtitle: 'Fondi in Escrow',
          description: 'Ordine confermato dal Maker e fondi trattenuti in sicurezza nel conto Escrow di Stripe.',
        },
        {
          id: 2,
          title: 'In Coda',
          subtitle: 'Slicing & Preparazione',
          description: 'File STL processato dallo slicer, gcode caricato sul piatto e filamento essiccato.',
        },
        {
          id: 3,
          title: 'In Stampa',
          subtitle: 'Estrusione strati',
          description: 'Macchina in funzione. Calcolo dinamico dello stato di avanzamento della stampa.',
        },
        {
          id: 4,
          title: 'Pulizia / Post-prod.',
          subtitle: 'Rimozione supporti',
          description: 'Raffreddamento, rimozione supporti manuale, cura UV e rifinitura della superficie.',
        },
        {
          id: 5,
          title: 'Pronto per Ritiro',
          subtitle: 'Controllo Qualità OK',
          description: 'Ispezione superata. Il pezzo è pronto per il ritiro diretto o la spedizione tracciata.',
        },
      ],
    },
    fileUploader: {
      unsupportedFormatAlert: 'Formato non supportato. Carica solo file con estensione .stl, .step o .obj',
      missingFileAlert: 'Carica prima un file 3D.',
      missingConsentsAlert: 'Tutte e 3 le caselle legali devono essere obbligatoriamente spuntate.',
      consentErrorAlert: 'Errore durante la registrazione del consenso',
      title: 'Caricamento Protetto & Tutela Proprietà Intellettuale',
      badge: 'GDPR & Audit Trail',
      subtitle: 'I tuoi modelli 3D sono crittografati in storage privato Supabase e visibili solo al Maker assegnato',
      readyForValidation: 'File pronto per la validazione',
      dropzoneTextPrefix: 'Trascina qui il file 3D oppure',
      dropzoneBrowse: 'sfoglia',
      acceptedFormats: 'Formati accettati: .stl, .step, .obj (Max 100 MB)',
      mandatoryDeclarationsTitle: 'Dichiarazioni Legali Obbligatorie (Tracciamento IP & Timestamp):',
      checkbox1Prefix: 'Accetto i',
      checkbox1Terms: 'Termini di Servizio',
      checkbox1And: "e l'",
      checkbox1Privacy: 'Informativa sulla Privacy (GDPR)',
      checkbox2Prefix: 'Dichiaro sotto la mia esclusiva responsabilità di',
      checkbox2Bold: 'possedere i diritti di riproduzione, copyright o licenza commerciale',
      checkbox2Suffix: 'per stampare questo modello 3D, sollevando la piattaforma e il Maker da ogni responsabilità legale.',
      checkbox3Prefix: 'Autorizzo il Maker selezionato ad accedere al file',
      checkbox3Bold: "esclusivamente per l'esecuzione della stampa",
      checkbox3Suffix: 'e ne vieto ogni ulteriore divulgazione o riutilizzo commerciale.',
      auditRecordedPrefix: 'Audit Trail registrato: IP',
      auditDatePrefix: 'Data:',
      auditBadgeSaved: 'ID Legal Trail Salvo',
      submittingConsents: 'Registrazione consensi in corso...',
      submitConsents: 'Valida Consensi e Procedi al Preventivo',
    },
    textToCad: {
      badge: 'Generatore 3D Assistito • Motore CAD Parametrico',
      headingLine1: 'Non hai il file 3D?',
      headingLine2: 'Descrivilo a parole.',
      subtitlePrefix: 'Scrivi che cosa desideri stampare: la nostra integrazione con la',
      subtitleSkill: 'skill cad',
      subtitleSuffix: 'genererà automaticamente la geometria solida millimetrica pronta per la bacheca.',
      promptPlaceholder: "Descrivi l'oggetto che vuoi creare (es. un vaso esagonale moderno con base larga)...",
      generating: 'Generazione in corso...',
      generateModel: 'Genera Modello',
      quickExamples: 'Esempi rapidi:',
      loadingTitle: 'Generazione Modello 3D con Skill CAD',
      loadingSteps: [
        'Analisi semantica del prompt e vincoli geometrici...',
        'Esecuzione modello parametrico tramite skill cad (build123d kernel)...',
        'Compilazione mesh STL watertight e calcolo volume solido...',
        'Validazione quote millimetriche ed estrazione scheda tecnica...',
      ],
      errorTitle: 'Impossibile completare la generazione',
      retryPrompt: 'Riprova con un altro prompt',
      downloadStlTooltip: 'Scarica file STL',
      downloadStl: 'Scarica STL',
      viewerControlsHint: 'Trascina per ruotare • Rotella per zoom',
      viewerWatertightBadge: 'STL Watertight • Validato ISO 2768-m',
      generatedModelBadge: 'Modello Generato',
      generatedModelSubtitlePrefix: 'Solido matematico compilato direttamente dal prompt tramite il kernel della',
      generatedModelSubtitleSkill: 'skill cad',
      dimensionsXyz: 'Dimensioni XYZ',
      solidVolume: 'Volume Solido',
      estimatedMass: 'Massa Stimata',
      recommendedMaterial: 'Materiale Consigliato',
      printCostEstimate: 'Stima Costo di Stampa',
      machineTime: 'Tempo Macchina',
      publishToBoard: 'Pubblica questa richiesta nella Bacheca',
      editPrompt: 'Modifica prompt o genera un altro pezzo',
      defaultError: 'Errore nella generazione CAD',
      samplePrompts: [
        { title: '🏺 Vaso esagonale', prompt: 'Un vaso esagonale moderno con base larga e pareti geometriche sottili' },
        { title: '📱 Supporto smartphone', prompt: 'Supporto da scrivania per smartphone inclinato a 60 gradi con asola passacavo' },
        { title: '⚙️ Ingranaggio 24 denti', prompt: 'Ingranaggio cilindrico a denti dritti diametro 60mm foro centrale 8mm' },
        { title: '📦 Scocca protettiva', prompt: 'Scocca per elettronica con fori di areazione laterali e bordi arrotondati' },
      ],
    },
    makerMap: {
      searchPlaceholder: 'Inserisci CAP o città (es. Milano, 20121, Roma, Torino)...',
      searchButton: 'Cerca',
      allMaterials: 'Tutti i materiali',
      searchRadiusLabel: 'Raggio di ricerca PostGIS: 30 km',
      yourLocation: 'La tua posizione',
      spatialEngine: 'Motore Spaziale Supabase PostGIS',
      makersFoundPrefix: 'Maker trovati nel raggio di 30 km:',
      kmAwaySuffix: 'km da te',
      reviewsSuffix: 'recensioni',
      completionRateLabel: 'Tasso di completamento',
      machineRateLabel: 'Tariffa Macchina',
      perHourSuffix: '/ora',
      availableMaterials: 'Materiali Disponibili:',
      quoteRequestedAlertPrefix: 'Preventivo richiesto con successo a',
      quoteRequestedAlertSuffix: "! L'algoritmo avvierà la transazione di Escrow.",
      requestQuoteCta: 'Richiedi Preventivo a questo Maker',
    },
    smartMatching: {
      title: 'Algoritmo di Smart Matching & Routing a Cascata',
      badge: 'Score Ponderato (1-100)',
      subtitle: 'Pesi: Vicinanza Geografica (40%), Valutazione Recensioni (30%), Tasso di Completamento (20%), Coda di Lavoro (10%)',
      tabRanking: 'Classifica Maker Ponderata',
      tabRouting: 'Simulatore Routing Cascata (4h)',
      overbookingPrefix: 'Protezione Overbooking attiva: Makers con',
      overbookingSuffix: 'esclusi a monte.',
      eligibleMakersSuffix: 'Maker idonei trovati',
      bestMatch: 'Miglior Match',
      finalMatchScore: 'Match Score Finale',
      factorProximity: 'Vicinanza (40%)',
      factorRating: 'Valutazione (30%)',
      factorCompletion: 'Completamento (20%)',
      factorQueue: 'Disponibilità Coda (10%)',
      routingTitle: 'Logica di Routing a Cascata con Finestra di 4 Ore',
      routingDesc: "L'algoritmo notifica prima il Maker con il Match Score più elevato (#1). Se il Maker non risponde o declina entro 4 ore, la proposta viene automaticamente revocata e passata al Maker #2, garantendo tempi certi al cliente.",
      simulateTimeoutCta: 'Simula Scadenza 4 Ore (Timeout Maker #1 → Routing a Maker #2)',
      auditTrailTitle: 'Audit Trail Routing Real-Time:',
      cascadeLog1: '[14:00] Ordine assegnato al Maker #1: {name} (Match Score: {score}/100)',
      cascadeLog2: '[16:00] Alert inattività 2h inviato al Maker #1 via email transazionale SMTP (Nodemailer).',
      cascadeLog3: '[18:00] TIMEOUT 4h SCADUTO: Maker #1 non ha risposto. Assegnazione revocata automaticamente.',
      cascadeLog4: '[18:01] Ordine riassegnato a cascata al Maker #2: {name} (Match Score: {score}/100)',
    },
    visionQa: {
      missingPhotosAlert: 'Devi scattare o caricare entrambe le 2 foto prima di avviare il controllo qualità!',
      title: 'Controllo Qualità AI (Vision Validation)',
      badge: 'Pre-Spedizione',
      subtitle: "Scatta 2 foto del manufatto per validare l'assenza di difetti tipici (delaminazione, warping, stringing)",
      loadPassingPhotos: 'Carica Foto Conforme',
      loadDefectivePhotos: 'Carica Foto Difettosa',
      photo1Badge: 'Foto 1: Angolo Frontale & Base',
      photo1Title: 'Foto 1: Angolo Frontale & Base',
      photo1Desc: "Inquadra la base del pezzo per verificare l'adesione e l'assenza di warping.",
      photo2Badge: 'Foto 2: Macro Layer & Dettagli',
      photo2Title: 'Foto 2: Macro Layer & Dettagli',
      photo2Desc: "Primo piano delle pareti verticali per verificare l'assenza di delaminazione o stringing.",
      takeOrUploadPhoto: 'Scatta o Carica Foto',
      qaApprovedTitle: "Qualità Approvata dall'AI (Spedizione Sbloccata)",
      qaRejectedTitle: 'Anomalia Rilevata: Spedizione Bloccata',
      confidenceScoreLabel: 'Punteggio Confidenza AI',
      minThreshold: 'Soglia minima: >85%',
      defectsDetectedLabel: 'Difetti Rilevati:',
      defectAlertSent: "⚠️ L'anomalia è stata inviata automaticamente alla dashboard di amministrazione per revisione.",
      defectDelamDesc: 'Delaminazione severa visibile sui layer intermedi (altezza Z ~45mm). Rischio di cedimento strutturale.',
      defectStringingDesc: 'Presenza di fili di estrusione non rimossi tra i fori passanti.',
      defectSummaryFail: 'La stampa non ha superato i requisiti minimi di coesione tra i layer. Spedizione bloccata: ristampa necessaria.',
      defectSummaryPass: 'Geometria perfetta, layer uniformi senza delaminazione né warping alla base. Tolleranze visive rispettate.',
      scanningVision: 'Scansione Vision in corso...',
      validateWithAi: 'Valida Foto con AI Vision (Test Conforme)',
      simulateDefect: 'Simula Rilevamento Difetto',
      shipmentConfirmedAlert: 'Spedizione confermata e codice di tracking generato!',
      confirmAndShip: 'Conferma & Spedisci Ordine',
    },
    threeViewer: {
      parseErrorAlert: 'Formato file non supportato o corrotto. Carica un file STL valido.',
      title: 'Visualizzatore 3D & Configuratore',
      badge: 'R3F + WebGL',
      noFileSelected: 'Nessun file selezionato',
      fdmTooltip: "Simula l'effetto della superficie a strati orizzontali di stampa FDM",
      fdmActive: 'Preview FDM Attiva',
      fdmInactive: 'Preview FDM',
      boundingBox: 'Bounding Box',
      resetScaleTooltip: 'Ripristina Scala 100%',
      uploadButton: 'Carica .STL / .STEP',
      dropHintTitle: 'Rilascia qui il file .STL o .STEP',
      dropHintSubtitle: 'Caricamento e analisi volumetrica istantanea',
      processingMesh: 'Elaborazione mesh 3D in corso...',
      scaleLabel: 'Scala:',
      filamentLabel: 'Filamento:',
      volumeLabel: 'Volume:',
      trianglesLabel: 'Triangoli:',
      colors: {
        Cyan: 'Ciano',
        Verde: 'Verde',
        Ambra: 'Ambra',
        Rosso: 'Rosso',
        Bianco: 'Bianco',
        Nero: 'Nero',
      },
      boxHeightPrefix: 'Z (Alt.):',
      boxDepthPrefix: 'Y (Prof.):',
    },
  },
  en: {
    common: {
      languageCode: 'EN',
      languageName: 'English',
      switchLanguageTooltip: "Click to switch to Italian / Clicca per l'Italiano",
      clientRole: 'CLIENT',
      makerRole: 'MAKER',
      piecesSingular: 'piece',
      piecesPlural: 'pieces',
      close: 'Close',
      cancel: 'Cancel',
      save: 'Save',
    },
    nav: {
      home: 'HOME',
      showcase2d: '2D SHOWCASE',
      requests: 'REQUESTS',
      activity: 'ACTIVITY',
      escrowRoom: 'ESCROW ROOM',
      signIn: 'Sign In',
      signOut: 'Sign Out',
    },
    invoices: {
      title: 'Tax Dashboard & Order Receipts',
      subtitle: 'Automated Stripe Tax handling: Hobbyists (Occasional Services) and Professionals (VAT Invoice)',
      totalDocuments: 'Total Documents',
      colReceiptDate: 'RECEIPT NO. / DATE',
      colMakerRegime: 'MAKER & TAX REGIME',
      colPlatformFee: 'PLATFORM FEE (15%)',
      colTotalPaid: 'TOTAL PAID',
      colDocument: 'DOCUMENT',
      orderPrefix: 'Order',
      vatBadge: 'VAT',
      hobbyistBadge: 'Hobbyist',
      businessRegimeNote: 'Professional VAT Invoice (Standard 22% VAT rate)',
      hobbyistRegimeNote: 'Occasional non-VAT service pursuant to Art. 67 DPR 917/86 (Hobbyist Maker)',
      vatLabel: 'VAT 22%',
      paidEscrow: 'Paid via Escrow',
      downloadPdf: 'Download PDF',
      pdfReadyAlert: 'PDF download generated for receipt {receipt}.',
    },
    priceCalculator: {
      title: 'Mathematical 3D Quoting Engine',
      badge: 'Server-Side Validated',
      subtitle: 'Algorithmic formula based on solid volume, infill density, machine time, and startup fee',
      selectMaterial: 'Select Material:',
      infillDensity: 'Infill Density (Internal Fill):',
      infillLow: '10% (Light/Eco)',
      infillRecommended: '20% (FDM Recommended)',
      infillSolid: '100% (Solid)',
      boundingBoxDimensions: 'Bounding Box Dimensions:',
      totalSolidVolume: 'Total Solid Volume:',
      productionBreakdownTitle: 'Production Cost Breakdown',
      calculating: 'Calculating...',
      filamentLabel: 'Filament ({grams}g of {material}):',
      machineTimeLabel: 'Estimated machine time ({hours}h @ €3.50/h):',
      hoursSuffix: 'h',
      startupFeeLabel: 'Machine startup & bed prep:',
      makerShareLabel: 'Maker Share (85%):',
      platformFeeLabel: 'Platform Fee & Escrow Guarantee (15%):',
      finalPriceLabel: 'Transparent Final Price:',
      acceptAndPayEscrow: 'Accept Quote & Pay with Escrow',
      orderStartedAlert: 'Order started successfully! €{total} held in Escrow.',
    },
    productionTracker: {
      title: 'Live Production Tracker',
      subtitle: 'Order status synced in real time with the local Maker',
      simulateStep: 'Simulate Step:',
      currentStagePrefix: 'Current Stage: Step',
      ofSteps: 'of',
      printTimeLabel: 'Print Time:',
      startLabel: 'Started: 11:30',
      estimatedEndLabel: 'Est. Finish: 18:00',
      escrowReleasedTitle: 'Escrow Funds Released Successfully!',
      escrowReleasedSubtitle: '€{makerAmount} credited to Maker (15% platform fee retained)',
      releasingFunds: 'Releasing funds...',
      confirmAndRelease: 'Confirm Receipt & Release Escrow (€{total})',
      steps: [
        {
          id: 1,
          title: 'Approved',
          subtitle: 'Funds in Escrow',
          description: 'Order confirmed by Maker and funds securely held in the Stripe Escrow account.',
        },
        {
          id: 2,
          title: 'Queued',
          subtitle: 'Slicing & Prep',
          description: 'STL file sliced, G-code loaded on build plate, and filament dried.',
        },
        {
          id: 3,
          title: 'Printing',
          subtitle: 'Layer Extrusion',
          description: 'Printer running. Dynamic tracking of print progress and layer time.',
        },
        {
          id: 4,
          title: 'Post-Processing',
          subtitle: 'Support Removal',
          description: 'Cooling, manual support removal, UV curing, and surface finishing.',
        },
        {
          id: 5,
          title: 'Ready for Pickup',
          subtitle: 'QC Passed',
          description: 'Quality inspection passed. Part is ready for local pickup or tracked shipping.',
        },
      ],
    },
    fileUploader: {
      unsupportedFormatAlert: 'Unsupported format. Please upload only .stl, .step, or .obj files.',
      missingFileAlert: 'Please upload a 3D file first.',
      missingConsentsAlert: 'All 3 mandatory legal checkboxes must be checked.',
      consentErrorAlert: 'Error while recording legal consent',
      title: 'Protected Upload & Intellectual Property Protection',
      badge: 'GDPR & Audit Trail',
      subtitle: 'Your 3D models are encrypted in private Supabase storage and accessible only to the assigned Maker',
      readyForValidation: 'File ready for validation',
      dropzoneTextPrefix: 'Drag & drop your 3D file here or',
      dropzoneBrowse: 'browse',
      acceptedFormats: 'Accepted formats: .stl, .step, .obj (Max 100 MB)',
      mandatoryDeclarationsTitle: 'Mandatory Legal Declarations (IP & Timestamp Tracking):',
      checkbox1Prefix: 'I accept the',
      checkbox1Terms: 'Terms of Service',
      checkbox1And: 'and the',
      checkbox1Privacy: 'Privacy Notice (GDPR)',
      checkbox2Prefix: 'I declare under my sole responsibility that I',
      checkbox2Bold: 'hold all reproduction rights, copyright, or commercial licenses',
      checkbox2Suffix: 'needed to 3D print this model, indemnifying the platform and the Maker.',
      checkbox3Prefix: 'I authorize the selected Maker to access the file',
      checkbox3Bold: 'strictly for executing this print job',
      checkbox3Suffix: 'and prohibit any further disclosure or commercial reuse.',
      auditRecordedPrefix: 'Audit Trail recorded: IP',
      auditDatePrefix: 'Date:',
      auditBadgeSaved: 'Legal Trail ID Saved',
      submittingConsents: 'Recording consents...',
      submitConsents: 'Validate Consents & Proceed to Quote',
    },
    textToCad: {
      badge: 'Assisted 3D Generator • Parametric CAD Engine',
      headingLine1: "Don't have a 3D file?",
      headingLine2: 'Describe it in words.',
      subtitlePrefix: 'Describe what you want to 3D print: our integration with the',
      subtitleSkill: 'cad skill',
      subtitleSuffix: 'automatically compiles a millimeter-accurate solid geometry ready for the board.',
      promptPlaceholder: 'Describe the object you want to create (e.g. a modern hexagonal vase with a wide base)...',
      generating: 'Generating...',
      generateModel: 'Generate Model',
      quickExamples: 'Quick examples:',
      loadingTitle: 'Generating 3D Model with CAD Skill',
      loadingSteps: [
        'Semantic prompt parsing and geometric constraint extraction...',
        'Running parametric CAD synthesis via cad skill (build123d kernel)...',
        'Compiling watertight STL mesh and computing solid volume...',
        'Validating millimeter tolerances and extracting technical spec sheet...',
      ],
      errorTitle: 'Unable to complete generation',
      retryPrompt: 'Try another prompt',
      downloadStlTooltip: 'Download STL file',
      downloadStl: 'Download STL',
      viewerControlsHint: 'Drag to rotate • Scroll to zoom',
      viewerWatertightBadge: 'Watertight STL • Validated ISO 2768-m',
      generatedModelBadge: 'Generated Model',
      generatedModelSubtitlePrefix: 'Mathematical solid compiled directly from your prompt using the',
      generatedModelSubtitleSkill: 'cad skill kernel',
      dimensionsXyz: 'Dimensions XYZ',
      solidVolume: 'Solid Volume',
      estimatedMass: 'Estimated Mass',
      recommendedMaterial: 'Recommended Material',
      printCostEstimate: 'Estimated Print Cost',
      machineTime: 'Machine Time',
      publishToBoard: 'Publish this request to the Board',
      editPrompt: 'Edit prompt or generate another part',
      defaultError: 'CAD generation error',
      samplePrompts: [
        { title: '🏺 Hexagonal Vase', prompt: 'A modern hexagonal vase with a wide base and thin geometric walls' },
        { title: '📱 Smartphone Stand', prompt: 'Desk smartphone stand tilted at 60 degrees with cable routing slot' },
        { title: '⚙️ 24-Tooth Gear', prompt: 'Cylindrical spur gear 60mm outer diameter with 8mm center bore' },
        { title: '📦 Protective Enclosure', prompt: 'Electronics housing with side ventilation slots and filleted edges' },
      ],
    },
    makerMap: {
      searchPlaceholder: 'Enter postal code or city (e.g. Milan, 20121, Rome, London)...',
      searchButton: 'Search',
      allMaterials: 'All Materials',
      searchRadiusLabel: 'PostGIS search radius: 30 km',
      yourLocation: 'Your location',
      spatialEngine: 'Supabase PostGIS Spatial Engine',
      makersFoundPrefix: 'Makers found within 30 km radius:',
      kmAwaySuffix: 'km away',
      reviewsSuffix: 'reviews',
      completionRateLabel: 'Completion rate',
      machineRateLabel: 'Machine Rate',
      perHourSuffix: '/hr',
      availableMaterials: 'Available Materials:',
      quoteRequestedAlertPrefix: 'Quote successfully requested from',
      quoteRequestedAlertSuffix: '! The platform will initialize your Escrow transaction.',
      requestQuoteCta: 'Request Quote from this Maker',
    },
    smartMatching: {
      title: 'Smart Matching & Cascading Routing Engine',
      badge: 'Weighted Score (1-100)',
      subtitle: 'Weights: Geographic Proximity (40%), Review Rating (30%), Completion Rate (20%), Queue Availability (10%)',
      tabRanking: 'Weighted Maker Ranking',
      tabRouting: 'Cascading Routing Simulator (4h)',
      overbookingPrefix: 'Overbooking protection active: Makers with',
      overbookingSuffix: 'are filtered out upstream.',
      eligibleMakersSuffix: 'eligible Makers found',
      bestMatch: 'Best Match',
      finalMatchScore: 'Final Match Score',
      factorProximity: 'Proximity (40%)',
      factorRating: 'Rating (30%)',
      factorCompletion: 'Completion (20%)',
      factorQueue: 'Queue Capacity (10%)',
      routingTitle: '4-Hour Window Cascading Routing Logic',
      routingDesc: 'The algorithm notifies the highest-scoring Maker (#1) first. If no acceptance arrives within 4 hours, the offer is automatically revoked and cascaded to Maker #2 to guarantee fast turnaround.',
      simulateTimeoutCta: 'Simulate 4h Timeout (Maker #1 Timeout → Route to Maker #2)',
      auditTrailTitle: 'Real-Time Routing Audit Trail:',
      cascadeLog1: '[14:00] Order assigned to Maker #1: {name} (Match Score: {score}/100)',
      cascadeLog2: '[16:00] 2h inactivity alert dispatched to Maker #1 via SMTP transactional email (Nodemailer).',
      cascadeLog3: '[18:00] 4h TIMEOUT EXPIRED: Maker #1 did not respond. Assignment automatically revoked.',
      cascadeLog4: '[18:01] Order cascaded to Maker #2: {name} (Match Score: {score}/100)',
    },
    visionQa: {
      missingPhotosAlert: 'You must capture or upload both photos before starting AI quality inspection!',
      title: 'AI Quality Control (Vision Validation)',
      badge: 'Pre-Shipment',
      subtitle: 'Upload 2 photos of the printed part to check for common defects (delamination, warping, stringing)',
      loadPassingPhotos: 'Load Passing Photos',
      loadDefectivePhotos: 'Load Defective Photos',
      photo1Badge: 'Photo 1: Front Angle & Base',
      photo1Title: 'Photo 1: Front Angle & Base',
      photo1Desc: 'Frame the base layer to verify bed adhesion and absence of warping.',
      photo2Badge: 'Photo 2: Macro Layers & Details',
      photo2Title: 'Photo 2: Macro Layers & Details',
      photo2Desc: 'Close-up of vertical walls to verify zero delamination or stringing.',
      takeOrUploadPhoto: 'Take or Upload Photo',
      qaApprovedTitle: 'Quality Approved by AI (Shipping Unlocked)',
      qaRejectedTitle: 'Defect Detected: Shipment Blocked',
      confidenceScoreLabel: 'AI Confidence Score',
      minThreshold: 'Min threshold: >85%',
      defectsDetectedLabel: 'Defects Detected:',
      defectAlertSent: '⚠️ Anomaly automatically forwarded to moderation dashboard for review.',
      defectDelamDesc: 'Severe delamination visible across mid-layers (Z height ~45mm). Risk of structural failure.',
      defectStringingDesc: 'Unremoved extrusion stringing detected between through-holes.',
      defectSummaryFail: 'Print failed minimum layer-adhesion requirements. Shipment blocked: reprint required.',
      defectSummaryPass: 'Clean geometry, uniform layers with zero delamination or base warping. Visual tolerances met.',
      scanningVision: 'Running AI Vision scan...',
      validateWithAi: 'Validate Photos with AI Vision (Pass Test)',
      simulateDefect: 'Simulate Defect Detection',
      shipmentConfirmedAlert: 'Shipment confirmed and tracking code generated!',
      confirmAndShip: 'Confirm & Ship Order',
    },
    threeViewer: {
      parseErrorAlert: 'Unsupported or corrupted file format. Please upload a valid STL file.',
      title: '3D Viewer & Configurator',
      badge: 'R3F + WebGL',
      noFileSelected: 'No file selected',
      fdmTooltip: 'Simulate horizontal FDM layer lines on surface',
      fdmActive: 'FDM Preview On',
      fdmInactive: 'FDM Preview',
      boundingBox: 'Bounding Box',
      resetScaleTooltip: 'Reset Scale to 100%',
      uploadButton: 'Upload .STL / .STEP',
      dropHintTitle: 'Drop your .STL or .STEP file here',
      dropHintSubtitle: 'Instant loading and volumetric analysis',
      processingMesh: 'Processing 3D mesh...',
      scaleLabel: 'Scale:',
      filamentLabel: 'Filament:',
      volumeLabel: 'Volume:',
      trianglesLabel: 'Triangles:',
      colors: {
        Cyan: 'Cyan',
        Verde: 'Green',
        Ambra: 'Amber',
        Rosso: 'Red',
        Bianco: 'White',
        Nero: 'Black',
      },
      boxHeightPrefix: 'Z (H):',
      boxDepthPrefix: 'Y (D):',
    },
  },
};
