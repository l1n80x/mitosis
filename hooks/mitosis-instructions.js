#!/usr/bin/env node
// mitosis — compatibility re-export of mode guidance from lifecycleEngine.js

'use strict';

const { getMitosisInstructions } = require('./lifecycleEngine');

module.exports = { getMitosisInstructions };
