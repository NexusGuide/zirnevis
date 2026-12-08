// JNI bridge between the app (ir.nexusguide.zirnevis.whisper.WhisperLib) and whisper.cpp.
// Built twice on arm64 (baseline armv8-a and armv8.2-a+dotprod+fp16); Kotlin loads the one the CPU supports.
#include <jni.h>
#include <android/log.h>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <string>
#include "whisper.h"

#define TAG "zfwhisper"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)

namespace {

struct Handle {
    whisper_context * ctx = nullptr;
    std::atomic<bool> abort{false};
    std::string vad; // Silero VAD model next to the whisper model, when present (whisper.cpp >= 1.7.6 runs it inside whisper_full)
};

// whisper.cpp's own VAD needs its Silero model file; the app does not download it yet, so this stays off unless
// ggml-silero-v5.1.2.bin (from huggingface.co/ggml-org/whisper-vad) sits in the same folder as the whisper model.
std::string vad_model_beside(const char * model_path) {
    std::string p = model_path ? model_path : "";
    size_t slash = p.find_last_of('/');
    std::string f = (slash == std::string::npos ? std::string() : p.substr(0, slash + 1)) + "ggml-silero-v5.1.2.bin";
    FILE * fp = fopen(f.c_str(), "rb");
    if (!fp) return std::string();
    fseek(fp, 0, SEEK_END);
    long n = ftell(fp);
    fclose(fp);
    return n > 100000 ? f : std::string();
}

struct CbData {
    JNIEnv * env;
    jobject cb;
    jmethodID mid;
    Handle * h;
    int last;
};

void on_progress(struct whisper_context *, struct whisper_state *, int progress, void * user) {
    auto * d = static_cast<CbData *>(user);
    if (!d || !d->cb || !d->mid || progress == d->last) return;
    d->last = progress;
    d->env->CallVoidMethod(d->cb, d->mid, (jint) progress);
    if (d->env->ExceptionCheck()) d->env->ExceptionClear();
}

bool on_abort(void * user) {
    auto * h = static_cast<Handle *>(user);
    return h && h->abort.load();
}

bool on_encoder_begin(struct whisper_context *, struct whisper_state *, void * user) {
    auto * h = static_cast<Handle *>(user);
    return !(h && h->abort.load());
}

void json_str(std::string & out, const char * s) {
    out.push_back('"');
    for (const unsigned char * p = (const unsigned char *) (s ? s : ""); *p; ++p) {
        unsigned char c = *p;
        if (c == '"') out += "\\\"";
        else if (c == '\\') out += "\\\\";
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else if (c == '\t') out += "\\t";
        else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); out += b; }
        else out.push_back((char) c);
    }
    out.push_back('"');
}

void silent_log(enum ggml_log_level, const char *, void *) {}

} // namespace

extern "C" {

JNIEXPORT jlong JNICALL
Java_ir_nexusguide_zirnevis_whisper_WhisperLib_nInit(JNIEnv * env, jclass, jstring jpath) {
    const char * path = env->GetStringUTFChars(jpath, nullptr);
    whisper_log_set(silent_log, nullptr);
    whisper_context_params cp = whisper_context_default_params();
    cp.use_gpu = false;
    cp.flash_attn = false;
    whisper_context * ctx = whisper_init_from_file_with_params(path, cp);
    std::string vad = ctx ? vad_model_beside(path) : std::string();
    env->ReleaseStringUTFChars(jpath, path);
    if (!ctx) return 0;
    auto * h = new Handle();
    h->ctx = ctx;
    h->vad = vad;
    if (!vad.empty()) LOGI("Silero VAD model found: %s", vad.c_str());
    return (jlong) (intptr_t) h;
}

JNIEXPORT void JNICALL
Java_ir_nexusguide_zirnevis_whisper_WhisperLib_nFree(JNIEnv *, jclass, jlong ptr) {
    auto * h = (Handle *) (intptr_t) ptr;
    if (!h) return;
    if (h->ctx) whisper_free(h->ctx);
    delete h;
}

JNIEXPORT void JNICALL
Java_ir_nexusguide_zirnevis_whisper_WhisperLib_nAbort(JNIEnv *, jclass, jlong ptr, jboolean on) {
    auto * h = (Handle *) (intptr_t) ptr;
    if (h) h->abort.store(on == JNI_TRUE);
}

JNIEXPORT jstring JNICALL
Java_ir_nexusguide_zirnevis_whisper_WhisperLib_nSystemInfo(JNIEnv * env, jclass) {
    return env->NewStringUTF(whisper_print_system_info());
}

/* samples: 16 kHz mono float. Returns UTF-8 JSON {"vad":false,"lang":"en","segments":[{"s":0.0,"e":1.2,"ns":0.02,"t":"…"}]}
   (ns = no-speech probability), or null when aborted/failed. */
JNIEXPORT jbyteArray JNICALL
Java_ir_nexusguide_zirnevis_whisper_WhisperLib_nFull(JNIEnv * env, jclass, jlong ptr, jfloatArray jsamples,
                                                     jstring jlang, jint threads, jboolean translate, jstring jprompt, jobject cb) {
    auto * h = (Handle *) (intptr_t) ptr;
    if (!h || !h->ctx) return nullptr;
    h->abort.store(false);

    const char * lang = env->GetStringUTFChars(jlang, nullptr);
    std::string langS = lang ? lang : "auto";
    env->ReleaseStringUTFChars(jlang, lang);
    std::string promptS;
    if (jprompt) { const char * pr = env->GetStringUTFChars(jprompt, nullptr); if (pr) promptS = pr; env->ReleaseStringUTFChars(jprompt, pr); }

    whisper_full_params p = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    p.n_threads = threads > 0 ? threads : 4;
    p.print_progress = false;
    p.print_realtime = false;
    p.print_timestamps = false;
    p.print_special = false;
    p.translate = translate == JNI_TRUE;
    p.language = langS.empty() ? "auto" : langS.c_str();
    p.detect_language = false;
    p.no_context = true;
    p.single_segment = false;
    p.suppress_blank = true;
    p.suppress_nst = true;
    p.initial_prompt = promptS.empty() ? nullptr : promptS.c_str();
    // OpenAI's fallback thresholds (whisper.cpp defaults, set explicitly): a window that looks like a loop or like no speech
    // is decoded again at a higher temperature or dropped
    p.entropy_thold = 2.4f;
    p.logprob_thold = -1.0f;
    p.no_speech_thold = 0.6f;
    if (!h->vad.empty()) {
        p.vad = true;
        p.vad_model_path = h->vad.c_str();
        p.vad_params = whisper_vad_default_params();
    }

    CbData d{env, cb, nullptr, h, -1};
    if (cb) {
        jclass cls = env->GetObjectClass(cb);
        d.mid = env->GetMethodID(cls, "onProgress", "(I)V");
        if (env->ExceptionCheck()) { env->ExceptionClear(); d.mid = nullptr; }
    }
    p.progress_callback = on_progress;
    p.progress_callback_user_data = &d;
    p.abort_callback = on_abort;
    p.abort_callback_user_data = h;
    p.encoder_begin_callback = on_encoder_begin;
    p.encoder_begin_callback_user_data = h;

    jsize n = env->GetArrayLength(jsamples);
    jfloat * samples = env->GetFloatArrayElements(jsamples, nullptr);
    int rc = whisper_full(h->ctx, p, samples, n);
    env->ReleaseFloatArrayElements(jsamples, samples, JNI_ABORT);
    if (rc != 0 || h->abort.load()) { LOGI("whisper_full rc=%d abort=%d", rc, (int) h->abort.load()); return nullptr; }

    std::string out = h->vad.empty() ? "{\"vad\":false,\"lang\":" : "{\"vad\":true,\"lang\":";
    int lid = whisper_full_lang_id(h->ctx);
    json_str(out, lid >= 0 ? whisper_lang_str(lid) : "");
    out += ",\"segments\":[";
    int ns = whisper_full_n_segments(h->ctx);
    for (int i = 0; i < ns; ++i) {
        if (i) out.push_back(',');
        char b[128];
        snprintf(b, sizeof b, "{\"s\":%.2f,\"e\":%.2f,\"ns\":%.3f,\"t\":",
                 whisper_full_get_segment_t0(h->ctx, i) / 100.0, whisper_full_get_segment_t1(h->ctx, i) / 100.0,
                 (double) whisper_full_get_segment_no_speech_prob(h->ctx, i));
        out += b;
        json_str(out, whisper_full_get_segment_text(h->ctx, i));
        out.push_back('}');
    }
    out += "]}";
    jbyteArray arr = env->NewByteArray((jsize) out.size());
    env->SetByteArrayRegion(arr, 0, (jsize) out.size(), (const jbyte *) out.data());
    return arr;
}

} // extern "C"
