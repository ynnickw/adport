module.exports = {
  hooks: {
    readPackage(pkg) {
      // tsup bundles declarations with the legacy TypeScript compiler API.
      if (pkg.name === "tsup" && pkg.version === "9.0.0") {
        delete pkg.peerDependencies.typescript;
        delete pkg.peerDependenciesMeta.typescript;
        pkg.dependencies.typescript = "6.0.3";
      }
      return pkg;
    },
  },
};
