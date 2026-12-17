# vLLM: Easy, Fast, and Cheap LLM Serving with PagedAttention

Official repository for the SOSP 2023 paper *Efficient Memory Management for Large Language Model Serving with PagedAttention* ([arXiv:2309.06180](https://arxiv.org/abs/2309.06180)).

## Core Architecture

- **PagedAttention**: Partitions each request's KV cache into non-contiguous fixed-size blocks, eliminating near-total internal fragmentation.
- **Continuous Batching & Prefix Caching**: Dynamically schedules incoming tokens and shares system-prompt KV blocks across concurrent requests.
- **Broad Quantization & Hardware Support**: FP8, INT4/AWQ/GPTQ, speculative decoding, and multimodal vision-language serving.
