#import "Negociador.h"
#import <dlfcn.h>
#import <objc/message.h>
#import <objc/runtime.h>

static void *avconference(void) {
  static void *handle;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    handle = dlopen("/System/Library/PrivateFrameworks/AVConference.framework/AVConference", RTLD_NOW);
  });
  return handle;
}

// Sin VRAE:0, el encoder puede adaptar la resolución en vez de descartar cuadros cuando está cargado.
static NSDictionary *(*featureListOriginal)(id, SEL);

static NSDictionary *featureListAdaptable(id settings, SEL sel) {
  NSDictionary *original = featureListOriginal(settings, sel);
  NSMutableDictionary *ajustada = [original mutableCopy];
  for (id clave in original) {
    NSString *valor = original[clave];
    if (![valor isKindOfClass:[NSString class]]) continue;
    NSMutableArray *tokens = [[valor componentsSeparatedByString:@";"] mutableCopy];
    [tokens removeObject:@"VRAE:0"];
    ajustada[clave] = [tokens componentsJoinedByString:@";"];
  }
  return ajustada;
}

static BOOL habilitarAdaptacion(void) {
  static BOOL habilitada;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    Class settings = NSClassFromString(@"AVCMediaStreamNegotiatorSettingsCoreDeviceScreenSharing");
    SEL sel = NSSelectorFromString(@"featureListString");
    Method metodo = class_getInstanceMethod(settings, sel);
    if (!metodo) return;
    featureListOriginal = (NSDictionary *(*)(id, SEL))method_getImplementation(metodo);
    class_replaceMethod(settings, sel, (IMP)featureListAdaptable, method_getTypeEncoding(metodo));
    habilitada = YES;
  });
  return habilitada;
}

id CCNegociadorCrear(NSInteger modo, NSDictionary *opciones, NSError **error) {
  if (!avconference() || !habilitarAdaptacion()) return nil;
  Class clase = NSClassFromString(@"AVCMediaStreamNegotiator");
  SEL init = NSSelectorFromString(@"initWithMode:options:error:");
  if (!clase || ![clase instancesRespondToSelector:init]) return nil;
  id objeto = ((id(*)(id, SEL))objc_msgSend)(clase, @selector(alloc));
  return ((id(*)(id, SEL, NSInteger, id, NSError **))objc_msgSend)(objeto, init, modo, opciones, error);
}

NSData *CCNegociadorOferta(id negociador) {
  SEL offer = NSSelectorFromString(@"offer");
  if (![negociador respondsToSelector:offer]) return nil;
  id oferta = ((id(*)(id, SEL))objc_msgSend)(negociador, offer);
  return [oferta isKindOfClass:[NSData class]] ? oferta : nil;
}

BOOL CCNegociadorDefinirRespuesta(id negociador, NSData *respuesta, NSError **error) {
  SEL setAnswer = NSSelectorFromString(@"setAnswer:withError:");
  if (![negociador respondsToSelector:setAnswer]) return NO;
  return ((BOOL(*)(id, SEL, id, NSError **))objc_msgSend)(negociador, setAnswer, respuesta, error);
}

NSString *CCNegociadorConstante(const char *nombre) {
  void *h = avconference();
  if (!h) return nil;
  void *p = dlsym(h, nombre);
  if (!p) return nil;
  id valor = *(__unsafe_unretained id *)p;
  return [valor isKindOfClass:[NSString class]] ? valor : nil;
}
