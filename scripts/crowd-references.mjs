// SHA-256 of each crowd fight's world at tick 152, used by bench:crowd and check:engines.
// A speedup must leave it unchanged; a rule change moves it. 93f1d7e, before the renderer
// speedup, through 7484447 give the earlier pair. The Lancer charge in 1d285ed changed both fights.
export const CROWD_REFERENCES = {
  80: {
    current: "9418e103c5fa8d1b2203c14866b134c20c7ad17357bed82e438a528e5877a970",
    beforeLancerCharge: "36e31553e2b06b2248c2c055c89a67f0abb801ef8c679b91f8a42c5357a349ce",
  },
  200: {
    current: "85a3c6d0280e410723d9deb8758a7f8277a039d12c417fb438d2b49b2e2d1fa4",
    beforeLancerCharge: "e4a56e810ac2ed97e00131c8d3995d0f0d01eab5722b1ef682fa4447856c5628",
  },
};
