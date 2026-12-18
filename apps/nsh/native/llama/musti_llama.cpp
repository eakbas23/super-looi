// Musti local brain shim over llama.cpp (pinned v1.2.0).
//
// Deliberately tiny C API so the Rust side never mirrors llama.cpp's
// by-value parameter structs. The model + context stay cached between
// turns (loading 2 GB per turn would be unusable) and are freed via
// musti_llama_release(), wired to the existing "release model memory"
// action. Generation is serialized with a mutex: one turn at a time,
// which also keeps Whisper and the LLM from running heavy work together.

#include "llama.h"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

typedef void (*musti_piece_cb)(const char * piece, void * userdata);

namespace {

std::mutex g_mutex;
llama_model * g_model = nullptr;
llama_context * g_ctx = nullptr;
std::string g_model_path;
int g_n_ctx = 0;
bool g_backend_ready = false;

void set_error(char * err, int err_cap, const char * message) {
    if (err && err_cap > 0) {
        std::strncpy(err, message, static_cast<size_t>(err_cap - 1));
        err[err_cap - 1] = '\0';
    }
}

void free_locked() {
    if (g_ctx) {
        llama_free(g_ctx);
        g_ctx = nullptr;
    }
    if (g_model) {
        llama_model_free(g_model);
        g_model = nullptr;
    }
    g_model_path.clear();
    g_n_ctx = 0;
}

bool ensure_loaded(const char * model_path, int n_ctx, int n_threads, char * err, int err_cap) {
    if (!g_backend_ready) {
        llama_backend_init();
        g_backend_ready = true;
    }
    if (g_model && g_model_path != model_path) {
        free_locked();
    }
    if (!g_model) {
        llama_model_params params = llama_model_default_params();
        params.n_gpu_layers = 0; // CPU only: Poco F5, no Vulkan backend shipped.
        params.load_mode = LLAMA_LOAD_MODE_MMAP;
        g_model = llama_model_load_from_file(model_path, params);
        if (!g_model) {
            set_error(err, err_cap, "llama_model_load_from_file failed");
            return false;
        }
        g_model_path = model_path;
    }
    if (g_ctx && g_n_ctx != n_ctx) {
        llama_free(g_ctx);
        g_ctx = nullptr;
    }
    if (!g_ctx) {
        llama_context_params params = llama_context_default_params();
        params.n_ctx = static_cast<uint32_t>(n_ctx);
        params.n_batch = 512;
        params.n_ubatch = 512;
        params.n_threads = n_threads;
        params.n_threads_batch = n_threads;
        params.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_AUTO;
        g_ctx = llama_init_from_model(g_model, params);
        if (!g_ctx) {
            set_error(err, err_cap, "llama_init_from_model failed");
            return false;
        }
        g_n_ctx = n_ctx;
    }
    return true;
}

} // namespace

extern "C" {

// Returns 0 on success, negative on failure with a message in err.
// Pieces are delivered through cb as they are generated (UTF-8 fragments;
// a multi-byte character may be split across pieces).
int musti_llama_generate(
    const char * model_path,
    const char * prompt,
    int max_tokens,
    int n_ctx,
    int n_threads,
    musti_piece_cb cb,
    void * userdata,
    const volatile int * cancel_flag,
    char * err,
    int err_cap) {
    std::lock_guard<std::mutex> lock(g_mutex);
    if (!model_path || !prompt || max_tokens <= 0 || n_ctx <= 0) {
        set_error(err, err_cap, "invalid arguments");
        return -1;
    }
    if (n_threads <= 0) n_threads = 4;
    if (!ensure_loaded(model_path, n_ctx, n_threads, err, err_cap)) {
        return -2;
    }

    const llama_vocab * vocab = llama_model_get_vocab(g_model);
    const int prompt_len = static_cast<int>(std::strlen(prompt));
    std::vector<llama_token> tokens(static_cast<size_t>(prompt_len) + 8);
    int n_tokens = llama_tokenize(
        vocab, prompt, prompt_len, tokens.data(), static_cast<int32_t>(tokens.size()),
        /*add_special=*/true, /*parse_special=*/true);
    if (n_tokens < 0) {
        tokens.resize(static_cast<size_t>(-n_tokens));
        n_tokens = llama_tokenize(
            vocab, prompt, prompt_len, tokens.data(), static_cast<int32_t>(tokens.size()),
            true, true);
    }
    if (n_tokens <= 0) {
        set_error(err, err_cap, "llama_tokenize failed");
        return -3;
    }
    tokens.resize(static_cast<size_t>(n_tokens));
    if (n_tokens + max_tokens > n_ctx) {
        set_error(err, err_cap, "prompt plus max_tokens exceeds context");
        return -4;
    }

    llama_memory_clear(llama_get_memory(g_ctx), /*data=*/true);

    // Prompt processing in n_batch-sized chunks.
    for (int offset = 0; offset < n_tokens; offset += 512) {
        const int chunk = std::min(512, n_tokens - offset);
        llama_batch batch = llama_batch_get_one(tokens.data() + offset, chunk);
        if (llama_decode(g_ctx, batch) != 0) {
            set_error(err, err_cap, "llama_decode failed during prompt");
            return -5;
        }
    }

    llama_sampler * sampler = llama_sampler_chain_init(llama_sampler_chain_default_params());
    llama_sampler_chain_add(sampler, llama_sampler_init_top_k(40));
    llama_sampler_chain_add(sampler, llama_sampler_init_top_p(0.9f, 1));
    llama_sampler_chain_add(sampler, llama_sampler_init_temp(0.7f));
    llama_sampler_chain_add(sampler, llama_sampler_init_dist(42));

    int result = 0;
    for (int i = 0; i < max_tokens; i++) {
        if (cancel_flag && *cancel_flag) break;
        const llama_token token = llama_sampler_sample(sampler, g_ctx, -1);
        if (llama_vocab_is_eog(vocab, token)) {
            break;
        }
        std::string piece(256, '\0');
        int piece_len = llama_token_to_piece(
            vocab, token, piece.data(), static_cast<int32_t>(piece.size()),
            /*lstrip=*/0, /*special=*/false);
        if (piece_len < 0) {
            piece.assign(static_cast<size_t>(-piece_len) + 1, '\0');
            piece_len = llama_token_to_piece(
                vocab, token, piece.data(), static_cast<int32_t>(piece.size()), 0, false);
        }
        if (piece_len > 0 && cb) {
            piece.resize(static_cast<size_t>(piece_len));
            cb(piece.c_str(), userdata);
        }
        llama_batch batch = llama_batch_get_one(const_cast<llama_token *>(&token), 1);
        if (llama_decode(g_ctx, batch) != 0) {
            set_error(err, err_cap, "llama_decode failed during generation");
            result = -6;
            break;
        }
    }
    llama_sampler_free(sampler);
    return result;
}

void musti_llama_release() {
    std::lock_guard<std::mutex> lock(g_mutex);
    free_locked();
}

} // extern "C"
