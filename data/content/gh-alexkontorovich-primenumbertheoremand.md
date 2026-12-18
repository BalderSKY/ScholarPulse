# PrimeNumberTheoremAnd (Lean 4 Blueprint)

> Collaborative formalization of the Prime Number Theorem and related analytic number theory theorems in **Lean 4** + **Mathlib**.

## 1. Mathematical Goal

The classical Prime Number Theorem states that the prime-counting function $\pi(x)$ satisfies:

$$\pi(x) \sim \frac{x}{\log x} \quad (x \to \infty)$$

Equivalently, in terms of the Chebyshev function $\psi(x) = \sum_{n \le x} \Lambda(n)$:

$$\lim_{x \to \infty} \frac{\psi(x)}{x} = 1$$

## 2. Why GitHub + Lean 4 Blueprint?

- **Machine-Checked Proofs**: Every theorem compiles against Lean 4's kernel with zero `sorry` placeholders.
- **Interactive Dependency Graph**: The LaTeX blueprint links directly to Lean declarations, allowing dozens of mathematicians to parallelize sub-lemmas on GitHub PRs.
- **Reproducible Research**: Readers can click **拉取最新 README.md** above to pull the latest live progress straight from GitHub.
