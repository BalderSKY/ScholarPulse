# FlashMLA

**FlashMLA** provides efficient Multi-Head Latent Attention (MLA) decoding kernels engineered for NVIDIA Hopper GPUs and variable-length sequences.

## Performance Highlights

- Paged KV cache with block size 64 for low-rank latent KV representations.
- Optimized BF16 and FP8 Tensor Core pipelines reaching up to 3000 GB/s HBM bandwidth utilization on H800 SXM5.
- Designed to pair directly with DeepSeek-V3 / R1 style architectures ([arXiv:2412.19437](https://arxiv.org/abs/2412.19437)).
