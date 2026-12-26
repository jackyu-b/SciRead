"""Generate representative single-column and dual-column STEM test PDFs."""

from __future__ import annotations

from pathlib import Path

import pymupdf


def generate_stem_dual_column_pdf(output_path: Path) -> Path:
    """Create a 3-page academic STEM PDF with mixed full-width & dual-column layouts, TOC, and formulas."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()

    # ------------------------------------------------------------ Page 1: Title/Abstract + Two Columns
    p1 = doc.new_page(width=595, height=842)  # A4
    p1.insert_textbox(
        pymupdf.Rect(50, 44, 545, 92),
        "Thermo-Mechanical Coupling in Viscoelastic Continua:\nA Mixed Finite Element Formulation",
        fontsize=15.5,
        fontname="helv",
        align=pymupdf.TEXT_ALIGN_CENTER,
    )
    p1.insert_textbox(
        pymupdf.Rect(50, 96, 545, 118),
        "A. Researcher, B. Scientist - Department of Continuum Mechanics & Heat Transfer",
        fontsize=9.5,
        fontname="helv",
        align=pymupdf.TEXT_ALIGN_CENTER,
    )
    p1.insert_textbox(
        pymupdf.Rect(62, 128, 533, 210),
        "Abstract - This paper investigates the coupled thermo-mechanical behavior of linear "
        "viscoelastic solids under cyclic loading. Starting from the Cauchy stress tensor and "
        "the first and second laws of thermodynamics, we derive a consistent constitutive equation "
        "including internal dissipation. Numerical experiments confirm second-order convergence in "
        "the energy norm for both quasi-static and transient regimes.",
        fontsize=9.5,
        fontname="tiro",
    )
    p1.draw_line(pymupdf.Point(50, 216), pymupdf.Point(545, 216), color=(0.7, 0.7, 0.7), width=0.6)

    left_col_1 = (
        "1. Introduction\n\n"
        "In continuum mechanics, the coupling between mechanical deformation and thermal "
        "conduction plays a critical role in high-strain-rate applications and polymer "
        "dampers. Classical uncoupled formulations neglect the energy dissipation generated "
        "by viscoelastic hysteresis, which leads to substantial underestimation of peak "
        "temperatures in long-duration cyclic loading.\n\n"
        "Consider a deformable body occupying a reference configuration B in R^3. The local "
        "balance of linear momentum in the absence of inertial forces reads:\n\n"
        "    div(sigma) + rho * b = 0                (1)\n\n"
        "where sigma is the symmetric Cauchy stress tensor, rho is the mass density, and "
        "b denotes the body force per unit mass. For infinitesimal strains, the symmetric "
        "strain tensor is given by eps = 0.5 * (grad u + (grad u)^T).\n\n"
        "Recent finite element implementations demonstrate that mixed stress-displacement "
        "discretizations effectively eliminate volumetric locking in nearly incompressible "
        "materials."
    )
    right_col_1 = (
        "2. Thermodynamic Framework\n\n"
        "The local energy balance equation combines mechanical power and Fourier heat "
        "conduction. In terms of the Helmholtz free energy psi(eps, T, xi), the Clausius-"
        "Duhem inequality requires nonnegative internal dissipation:\n\n"
        "    sigma:eps_dot - rho*(psi_dot+s*T_dot) - q.gradT/T >= 0  (2)\n\n"
        "where s is the specific entropy, T > 0 is the absolute temperature, and q = -k grad T "
        "is the heat flux vector with thermal conductivity k.\n\n"
        "Following standard internal-variable theory, the viscoelastic stress decomposes "
        "into an equilibrium contribution and an overstress branch governed by a relaxation "
        "time tau. Table 1 summarizes the baseline material parameters used in Section 4.\n\n"
        "Table 1. Baseline material properties.\n"
        "Parameter      Symbol    Value       Unit\n"
        "Young modulus    E       2.4         GPa\n"
        "Poisson ratio    nu      0.38        -\n"
        "Conductivity     k       0.25        W/(m*K)\n"
        "Relaxation time  tau     1.5         s"
    )
    p1.insert_textbox(pymupdf.Rect(50, 232, 286, 770), left_col_1, fontsize=9.8, fontname="helv")
    p1.insert_textbox(pymupdf.Rect(309, 232, 545, 770), right_col_1, fontsize=9.8, fontname="helv")
    p1.insert_text(pymupdf.Point(290, 812), "1", fontsize=9, fontname="helv")

    # ------------------------------------------------------------ Page 2: Single-column Fluid / EM
    p2 = doc.new_page(width=595, height=842)
    single_col_2 = (
        "3. Magnetohydrodynamic & Plasma Transport Equations\n\n"
        "When an electrically conducting fluid interacts with an applied magnetic field B, "
        "the incompressible Navier-Stokes equations couple directly with Maxwell's equations "
        "through the Lorentz force J x B. Neglecting displacement currents in the low-frequency "
        "magnetohydrodynamic (MHD) limit, the governing system reads:\n\n"
        "    rho * (du/dt + (u . grad) u) = -grad p + mu * laplacian(u) + J x B      (3)\n"
        "    div(u) = 0                                                              (4)\n"
        "    curl(E) = -dB/dt,   curl(B) = mu_0 * J                                  (5)\n\n"
        "Here u is the velocity field, p is pressure, mu is dynamic viscosity, and mu_0 is "
        "the vacuum permeability. The dimensionless Reynolds number Re = rho * U * L / mu "
        "characterizes the ratio of inertial to viscous forces, while the Debye length "
        "lambda_D measures electrostatic screening distance inside a quasi-neutral plasma.\n\n"
        "Fig. 1. Schematic of boundary layer development inside a conducting channel under "
        "a transverse magnetic field B_0. Hartman boundary layers thin inversely with Ha.\n\n"
        "To solve Eqs. (3)-(5) numerically, a backward-Euler temporal scheme combined with "
        "Taylor-Hood (P2-P1) elements is employed. The nonlinear convective term is linearized "
        "via Newton-Raphson iteration with a relative residual tolerance of 1e-8."
    )
    p2.insert_textbox(pymupdf.Rect(58, 56, 537, 740), single_col_2, fontsize=10.5, fontname="helv")
    p2.draw_rect(pymupdf.Rect(140, 480, 455, 600), color=(0.25, 0.45, 0.65), width=1.1)
    p2.insert_text(pymupdf.Point(225, 545), "[Fig. 1: MHD Channel Diagram]", fontsize=10, fontname="helv", color=(0.25, 0.45, 0.65))
    p2.insert_text(pymupdf.Point(290, 812), "2", fontsize=9, fontname="helv")

    # ------------------------------------------------------------ Page 3: Conclusion & References (2-col)
    p3 = doc.new_page(width=595, height=842)
    p3.insert_textbox(
        pymupdf.Rect(50, 52, 286, 700),
        "4. Numerical Convergence\n\n"
        "Mesh refinement studies were conducted on structured grids with h = 1/8, 1/16, "
        "1/32, and 1/64. The L2 error in displacement and temperature decayed at the "
        "expected optimal rate O(h^2). Moreover, the staggered operator-splitting solver "
        "reduced wall-clock runtime by 37% compared to the fully monolithic Newton scheme "
        "without compromising thermodynamic stability.\n\n"
        "5. Conclusion\n\n"
        "A thermodynamically consistent mixed finite element framework has been presented "
        "for viscoelastic continua and MHD channel flows. Future work will extend the "
        "method to large-strain finite deformation and anisotropic thermal conductivity.",
        fontsize=9.8,
        fontname="helv",
    )
    p3.insert_textbox(
        pymupdf.Rect(309, 52, 545, 700),
        "References\n\n"
        "[1] Holzapfel, G. A. (2000). Nonlinear Solid Mechanics: A Continuum Approach for "
        "Engineering. John Wiley & Sons.\n\n"
        "[2] Reddy, J. N. (2013). An Introduction to Continuum Mechanics (2nd ed.). "
        "Cambridge University Press.\n\n"
        "[3] Hughes, T. J. R. (2000). The Finite Element Method: Linear Static and Dynamic "
        "Finite Element Analysis. Dover Publications.\n\n"
        "[4] Chen, F. F. (2016). Introduction to Plasma Physics and Controlled Fusion "
        "(3rd ed.). Springer.",
        fontsize=9.5,
        fontname="helv",
    )
    p3.insert_text(pymupdf.Point(290, 812), "3", fontsize=9, fontname="helv")

    doc.set_metadata(
        {
            "title": "Thermo-Mechanical Coupling in Viscoelastic Continua",
            "author": "A. Researcher, B. Scientist",
            "subject": "Continuum Mechanics & Heat Transfer Sample",
        }
    )
    doc.set_toc(
        [
            [1, "1. Introduction", 1],
            [1, "2. Thermodynamic Framework", 1],
            [1, "3. MHD & Plasma Transport", 2],
            [1, "4. Numerical Convergence", 3],
            [1, "5. Conclusion", 3],
            [1, "References", 3],
        ]
    )
    doc.save(str(output_path))
    doc.close()
    return output_path


if __name__ == "__main__":
    out = Path(__file__).resolve().parents[1] / "samples" / "stem_sample.pdf"
    generate_stem_dual_column_pdf(out)
    print(f"Generated: {out}")
