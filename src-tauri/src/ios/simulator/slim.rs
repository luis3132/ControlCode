//! El modo liviano: apagar los servicios de iOS que pesan y que quien prueba una app o un sitio no suele
//! usar.
//!
//! El `launchd_sim` de cada simulador lee, cuando arranca, la lista de servicios apagados de un archivo en
//! la Mac (`/private/var/tmp/com.apple.CoreSimulator.SimDevice.<UDID>/disabled.plist`: etiqueta → `true`).
//! Es lo que descubrió la herramienta simslim; la opción de arranque `disabled_jobs` no hace esto. Control
//! Code pone las etiquetas de abajo en el archivo con el simulador apagado, lo prende, y en cuanto existe
//! la pantalla devuelve el archivo original: el `launchd_sim` ya lo leyó y no lo lee de nuevo, así que ese
//! arranque queda liviano y los demás, normales.
//!
//! Medido (por ADE-AGS) en un iPhone 17 (iOS 27.0), 120 s después del arranque: 288 → 106 procesos, 495% →
//! 1% de CPU, 7 GB → 0,5 GB de memoria comprimida en la Mac. La pantalla de inicio, Safari (localhost) y
//! Ajustes funcionan.
//!
//! Quedan prendidos a propósito: push, compras y App Store, Safari y universal links, `assistantd`, `gamed`
//! y `sharingd` (sin ellos iOS se la pasa intentando levantarlos). Quedan afuera: widgets y fondo animado,
//! Siri e Intelligence, Spotlight, iCloud, Mail/Calendario/Contactos, familia y Tiempo en pantalla, Salud y
//! Fitness, análisis de Fotos, Mapas/News/Clima, iMessage y FaceTime, aparatos cercanos y telemetría. Por
//! eso viene apagado: quien prueba algo de eso lo vería fallar sin saber por qué.

use std::path::PathBuf;

/// Los servicios que apaga el modo liviano, por grupo (las categorías de simslim).
pub const LABELS: &[&str] = &[
    // Widgets y fondo animado.
    "com.apple.PosterBoard", "com.apple.chronod", "com.apple.liveactivitiesd", "com.apple.navd",
    // Siri, Intelligence y aprendizaje en el aparato.
    "com.apple.assistant_cdmd", "com.apple.assistant_service", "com.apple.siriactionsd", "com.apple.siriinferenced",
    "com.apple.siriknowledged", "com.apple.sirittsd", "com.apple.siri.context.service", "com.apple.siri.acousticsignature",
    "com.apple.corespeechd", "com.apple.voiced", "com.apple.voicebankingd", "com.apple.speechmodeltrainingd",
    "com.apple.intelligenceplatformd", "com.apple.intelligencecontextd", "com.apple.intelligenceflowd", "com.apple.intelligencetasksd",
    "com.apple.generativeexperiencesd", "com.apple.knowledgeconstructiond", "com.apple.naturallanguaged", "com.apple.textunderstandingd",
    "com.apple.modelcatalogd", "com.apple.modelmanagerd", "com.apple.mlhostd", "com.apple.mlruntimed", "com.apple.suggestd",
    "com.apple.parsecd", "com.apple.parsec-fbf", "com.apple.proactiveeventtrackerd",
    // Spotlight.
    "com.apple.searchd", "com.apple.searchtoold", "com.apple.spotlightknowledged", "com.apple.spotlightknowledged.updater",
    "com.apple.corespotlightservice",
    // iCloud y cuenta de Apple.
    "com.apple.appleaccountd", "com.apple.appleaccounttransparencyd", "com.apple.appleidsetupd", "com.apple.akd", "com.apple.cloudd",
    "com.apple.cloudphotod", "com.apple.ckdiscretionaryd", "com.apple.cloudsettingssyncagent", "com.apple.bird", "com.apple.syncdefaultsd",
    "com.apple.cdpd", "com.apple.sosd", "com.apple.SecureBackupDaemon", "com.apple.TrustedPeersHelper",
    "com.apple.protectedcloudstorage.protectedcloudkeysyncing", "com.apple.icloudmailagent", "com.apple.icloudsubscriptionoptimizerd",
    "com.apple.communicationtrustd",
    // Mail, Calendario, Recordatorios y Contactos.
    "com.apple.email.maild", "com.apple.exchangesyncd", "com.apple.dataaccess.dataaccessd", "com.apple.calaccessd", "com.apple.remindd",
    "com.apple.contactsd", "com.apple.contacts.postersyncd", "com.apple.peopled",
    // Familia y Tiempo en pantalla.
    "com.apple.familycircled", "com.apple.FamilyControlsAgent", "com.apple.familynotification", "com.apple.askpermissiond",
    "com.apple.asktod", "com.apple.ScreenTimeAgent", "com.apple.ScreenTimeSettingsAgent", "com.apple.UsageTrackingAgent",
    // Salud, Casa y Fitness.
    "com.apple.healthd", "com.apple.healthappd", "com.apple.healthcontentd", "com.apple.healtheventsd", "com.apple.healthrecordsd",
    "com.apple.finhealthd", "com.apple.homed", "com.apple.homeeventsd", "com.apple.fitcore", "com.apple.fitcore.session",
    "com.apple.fitnesscoachingd", "com.apple.fitnessintelligenced", "com.apple.activityawardsd", "com.apple.activitysharingd",
    // Fotos y multimedia.
    "com.apple.photoanalysisd", "com.apple.photosface", "com.apple.mediaanalysisd", "com.apple.mediaanalysisd.service",
    "com.apple.mediastream.mstreamd", "com.apple.medialibraryd", "com.apple.assetsd", "com.apple.assetsd.nebulad",
    // Apps de Apple que sincronizan solas.
    "com.apple.newsd", "com.apple.weatherd", "com.apple.Maps.mapssyncd", "com.apple.Maps.mapspushd", "com.apple.Maps.geocorrectiond",
    "com.apple.maps.destinationd", "com.apple.MapKit.SnapshotService", "com.apple.jetpackassetd", "com.apple.tipsd", "com.apple.gamesaved",
    "com.apple.GameController.gamecontrollerd",
    // iMessage y FaceTime.
    "com.apple.identityservicesd", "com.apple.ids_simd", "com.apple.imautomatichistorydeletionagent", "com.apple.imcore.imtransferagent",
    "com.apple.imdpersistence.IMDPersistenceAgent", "com.apple.facetimemessagestored", "com.apple.telephonyutilities.callservicesd",
    // Aparatos cercanos.
    "com.apple.rapportd", "com.apple.companiond", "com.apple.carkitd", "com.apple.wcd", "com.apple.tvremoted", "com.apple.avatarsd",
    "com.apple.stickersd", "com.apple.sociallayerd", "com.apple.announced", "com.apple.findmy.findmylocated",
    // Telemetría, anuncios y experimentos.
    "com.apple.ap.adprivacyd", "com.apple.ap.promotedcontentd", "com.apple.diagnosticextensionsd", "com.apple.feedbackd",
    "com.apple.rtcreportingd", "com.apple.securityuploadd", "com.apple.geoanalyticsd", "com.apple.triald", "com.apple.followupd",
    "com.apple.purplebuddy.budd", "com.apple.devicecheckd",
    // Wallet, multimedia de Apple y las tareas de fondo de Safari (del catálogo de NeoSimulator, que viene
    // de simslim). Safari, el push de los sitios (`webpushd`) y los universal links (`swcd`) siguen
    // prendidos.
    "com.apple.passd", "com.apple.financed", "com.apple.merchantd", "com.apple.musicd", "com.apple.videosubscriptionsd",
    "com.apple.assetsubscriptiond", "com.apple.itunescloudd", "com.apple.SafariBookmarksSyncAgent", "com.apple.Safari.passwordbreachd",
    "com.apple.Safari.SafeBrowsing.Service", "com.apple.safarifetcherd", "com.apple.WebBookmarks.webbookmarksd",
    "com.apple.webkit.adattributiond", "com.apple.webprivacyd",
    // El resto.
    "com.apple.coreidvd", "com.apple.businessservicesd", "com.apple.deviceaccessd", "com.apple.replicatord", "com.apple.linkd",
    "com.apple.ind", "com.apple.storagedatad", "com.apple.StatusKitAgent", "com.apple.countryd", "com.apple.mobileassetd",
    "com.apple.managedconfiguration.passcodenagd",
];

/// Un UDID de verdad (hexadecimal y guiones): pasa a ser parte de una ruta, así que nada de `/` ni `..`.
pub fn valid_udid(udid: &str) -> bool {
    udid.len() == 36 && udid.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// La carpeta con los datos de launchd del simulador en la Mac.
pub fn dir(udid: &str) -> Option<PathBuf> {
    valid_udid(udid).then(|| PathBuf::from(format!("/private/var/tmp/com.apple.CoreSimulator.SimDevice.{udid}")))
}

/// El archivo que lee el `launchd_sim` y la copia del original que guarda Control Code mientras lo cambia.
/// Una copia vacía quiere decir "no había archivo".
pub fn paths(udid: &str) -> Option<(PathBuf, PathBuf)> {
    let dir = dir(udid)?;
    Some((dir.join("disabled.plist"), dir.join("disabled.cc-original.plist")))
}
