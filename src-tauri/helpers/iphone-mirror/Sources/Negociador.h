// Puente mínimo al AVCMediaStreamNegotiator (AVConference, Objective-C), cargado con dlopen: solo el
// negociador local, que arma la oferta y lee la respuesta. AVCVideoStream/MediaStreamSession exigen un
// entitlement restringido y quedan afuera.
#import <Foundation/Foundation.h>

/// Crea el negociador en el `modo` (5 = CoreDeviceScreenSharing). `nil` si AVConference no carga.
id _Nullable CCNegociadorCrear(NSInteger modo, NSDictionary * _Nonnull opciones, NSError * _Nullable * _Nullable error);
NSData * _Nullable CCNegociadorOferta(id _Nonnull negociador);
BOOL CCNegociadorDefinirRespuesta(id _Nonnull negociador, NSData * _Nonnull respuesta, NSError * _Nullable * _Nullable error);
/// El valor de una constante `NSString *` que exporta AVConference (`nil` si no existe).
NSString * _Nullable CCNegociadorConstante(const char * _Nonnull nombre);
