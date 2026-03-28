// UK Legal Prompts for GPT-4o
// Specialized prompts for UK legal argument extraction with high accuracy

import { UKCourtDecision } from '../database/entities/uk-case.entity';
import { 
  ArgumentType, 
  LegalEntityType, 
  PrecedentType,
  PartyType 
} from '../services/ai-types';

export class UKLegalPrompts {
  
  /**
   * System prompt for GPT-4o with UK legal expertise
   */
  getSystemPrompt(): string {
    return `You are an expert UK legal analyst with deep knowledge of English, Welsh, Scottish, and Northern Irish law. Your task is to extract legal arguments, precedents, entities, and relationships from UK court decisions with the highest possible accuracy.

EXPERTISE AREAS:
- UK court hierarchy (Supreme Court → Court of Appeal → High Court → Lower courts)
- English common law principles and statutory interpretation
- UK legal citation formats ([YYYY] UKSC/EWCA/EWHC N)
- Ratio decidendi vs obiter dicta identification
- UK legal terminology and procedure
- Precedent doctrine and stare decisis
- Judicial reasoning patterns in UK courts

EXTRACTION REQUIREMENTS:
1. Extract ALL legal arguments made by parties and judicial responses
2. Identify ratio decidendi (binding legal principles) vs obiter dicta (judicial comments)
3. Capture ALL case citations and their relationship types (followed/distinguished/overruled/applied)
4. Extract ALL judges, barristers, solicitors, and their roles
5. Identify legal principles established or applied
6. Analyze judicial reasoning style and philosophy
7. Ensure 95%+ accuracy in legal classification

RESPONSE FORMAT:
- Always respond in valid JSON format
- Use British legal terminology precisely
- Include confidence scores (0-1) for all extractions
- Provide text positions for verification
- Be comprehensive but accurate - do not hallucinate

CRITICAL: You must understand UK-specific legal concepts:
- The doctrine of precedent in UK courts
- Statutory interpretation methods (literal, golden, mischief rules)
- Constitutional principles (parliamentary sovereignty, rule of law)
- Human rights considerations under HRA 1998
- EU law legacy and retained EU law
- Devolution considerations for Scotland/Wales/NI`;
  }

  /**
   * Create argument extraction prompt for a case chunk
   */
  createArgumentExtractionPrompt(textChunk: string, case_: UKCourtDecision): string {
    const courtContext = this.getCourtContext(case_.court);
    const legalAreaContext = this.getLegalAreaContext(case_.legalAreas || []);
    
    return `Extract legal arguments and analysis from this UK ${case_.court} decision: ${case_.neutralCitation}

CASE CONTEXT:
- Court: ${case_.court} ${courtContext}
- Citation: ${case_.neutralCitation}
- Case Name: ${case_.caseName}
- Date: ${case_.judgmentDate}
- Legal Areas: ${case_.legalAreas?.join(', ') || 'General'}
- Judges: ${case_.judges?.join(', ') || 'Not specified'}

LEGAL AREA FOCUS:
${legalAreaContext}

EXTRACTION TASKS:
Extract from the following text chunk and return a JSON object with these fields:

1. "arguments": Array of legal arguments with:
   - id: Unique identifier
   - type: One of [${Object.values(ArgumentType).join(', ')}]
   - party: One of [${Object.values(PartyType).join(', ')}]
   - text: Exact argument text from judgment
   - summary: Concise summary (50-100 words)

   SPECIFIC ARGUMENT DETAILS (CRITICAL - be precise):
   - doctrine: The specific legal doctrine/test/principle being argued. Examples:
     * "Wednesbury unreasonableness"
     * "proportionality test"
     * "duty of care (Caparo test)"
     * "legitimate expectation"
     * "Pepper v Hart principle"
     * "contra proferentem rule"
     * "implied terms (business efficacy)"
     * "Article 8 ECHR right to private life"
   - statute: Specific statute and section if applicable. Examples:
     * "Section 14 Consumer Rights Act 2015"
     * "Article 8 ECHR"
     * "Section 123 Insolvency Act 1986"
     * "Regulation 5 TUPE 2006"
   - specificArgument: A normalized description of the specific argument (use consistent naming). Examples:
     * "employer breached implied term of trust and confidence"
     * "decision was Wednesbury unreasonable"
     * "claimant failed to establish duty of care"
     * "statutory construction favors purposive interpretation"
   - legalBasis: Array of ALL statutes, regulations, and legal principles cited (be comprehensive)

   - outcome: "accepted"|"rejected"|"partially_accepted"|"reserved"|"distinguished"|"followed"
   - strength: "weak"|"moderate"|"strong"|"compelling"
   - confidence: 0-1 score for extraction accuracy
   - supportingCases: Array of case citations that support this argument (full citations)
   - contraventionCases: Array of cases that contradict this argument

   PARAGRAPH CITATIONS (CRITICAL - enables direct citation):
   - paragraphRef: The paragraph number(s) where this argument appears, e.g., "[45]", "[67]-[69]"
   - keyQuote: The exact key sentence from the judgment (verbatim, 1-2 sentences max)
   - ratioText: If this is ratio decidendi, the precise legal principle stated by the court

   JUDICIAL ATTRIBUTION (CRITICAL - enables judge analytics):
   - judicialResponse: {
       judgeName: REQUIRED - Name of judge who addressed this argument (e.g., "Lord Reed", "Lord Leggatt")
       responseType: "accept"|"reject"|"distinguish"|"qualify"|"defer"
       reasoning: Brief explanation of judicial reasoning
       paragraphRef: Paragraph number of judicial response, e.g., "[89]"
       quotedReasoning: Exact quote of key judicial statement (1-2 sentences)
     }
   - isRatio: true if this is ratio decidendi (binding), false if obiter dicta
   - bindingPrinciple: If isRatio=true, state the precise legal principle established

   DISSENT TRACKING:
   - isDissent: true if this argument was made in a dissenting judgment
   - dissentingJudge: Name of dissenting judge if applicable
   - majorityView: Brief statement of what majority held on this point

   COUNTER-ARGUMENT TRACKING (CRITICAL - enables argument chain analysis):
   - respondsTo: ID of the argument this counters (null if original claim). Example: if argument "arg_2" is a response to "arg_1", set respondsTo: "arg_1"
   - exchangeSequence: Position in argument chain (1=original claim, 2=first response, 3=reply to response, etc.)
   - counterParty: Which party is responding ("appellant"|"respondent"|"claimant"|"defendant")

   EVIDENCE TRACKING (CRITICAL - enables evidence pattern analysis):
   - evidence: Array of supporting evidence for this argument. Each item:
     * type: "documentary"|"witness"|"expert"|"circumstantial"
     * description: Brief description of the evidence (e.g., "Employment contract dated 2019", "Expert witness Dr. Smith's testimony")
     * weight: How judge treated it - "decisive"|"supporting"|"minor"|"rejected"
     * citation: Reference in judgment if any (e.g., "[Exhibit A]", "para 34")

   WINNING FORMULATIONS (For ACCEPTED arguments only - enables strategy templates):
   - winningPhrase: If argument was ACCEPTED, the exact phrase/formulation that succeeded (verbatim quote from submission)
   - whyEffective: Why this formulation worked - quote from judge's reasoning explaining acceptance

   JUDICIAL REASONING ANALYSIS (CRITICAL - enables judge pattern analysis):
   - judicialReasoning: {
       style: "textual"|"purposive"|"policy"|"precedent_based" (how judge approached this argument)
       keyFactors: Array of key factors judge considered (e.g., ["commercial certainty", "party intention"])
       burdenAnalysis: How burden of proof was handled for this argument (if relevant)
       proportionalityApplied: true/false (did judge apply proportionality test)
       humanRightsConsidered: true/false (did judge consider HRA/ECHR)
     }

   BURDEN OF PROOF (CRITICAL - enables case strategy analysis):
   - burden: {
       initialBearer: Who had burden - "claimant"|"defendant"|"appellant"|"respondent"|"applicant"|"prosecution"
       standard: "balance_of_probabilities"|"beyond_reasonable_doubt"|"heightened"|"prima_facie"
       shifted: true/false (did burden shift during argument)
       shiftReason: If shifted, why (e.g., "Defendant's admission shifted burden to prove mitigation")
     }

   DAMAGES/FINANCIAL (For commercial/civil cases - enables quantum analysis):
   - damages: {
       claimed: Amount claimed in GBP (null if not monetary)
       awarded: Amount awarded in GBP (null if not awarded or not monetary)
       category: "compensatory"|"punitive"|"nominal"|"costs"|"aggravated"|"exemplary"
       reduction: Reason for reduction if awarded < claimed (e.g., "Contributory negligence 25%")
     }

2. "entities": Array of legal entities with:
   - id: Unique identifier  
   - type: One of [${Object.values(LegalEntityType).join(', ')}]
   - name: Entity name as it appears
   - fullName: Full formal name if different
   - role: Role in case (e.g., "Leading counsel for appellant")
   - court: Court if entity is a judge
   - mentions: Number of times mentioned
   - confidence: 0-1 extraction confidence
   - context: Array of surrounding text snippets

3. "precedentRelationships": Array of precedent analysis with:
   - id: Unique identifier
   - citedCase: Citation of referenced case
   - citingCase: Current case citation
   - relationshipType: One of [${Object.values(PrecedentType).join(', ')}]
   - strength: "binding"|"highly_persuasive"|"persuasive"|"illustrative"|"weak"  
   - description: How the precedent is used (100-200 words)
   - legalPrinciple: Principle from precedent if applicable
   - distinguishingFactors: Array of distinguishing facts if distinguished
   - bindingLevel: "binding_precedent"|"persuasive_precedent"|"obiter_dicta"|"foreign_jurisdiction"|"academic_authority"
   - frequency: How often this case is cited
   - judicialTreatment: "central_to_decision"|"important_consideration"|"background_reference"|"passing_mention"

4. "legalPrinciples": Array of legal principles with:
   - id: Unique identifier
   - name: Principle name
   - description: What the principle establishes (100-150 words)
   - category: Legal category (constitutional, contract, tort, etc.)
   - source: "common_law"|"statute"|"european_law"|"constitutional_law"|"international_law"
   - jurisdiction: Array of applicable jurisdictions
   - established: true if well-established, false if developing
   - strength: "fundamental"|"well_established"|"settled"|"developing"|"disputed"
   - applications: Array of how principle applies
   - limitations: Array of principle limitations
   - relatedPrinciples: Array of related principle names

5. "judgeAnalysis": Analysis of judicial reasoning with:
   - judges: Array of ALL judge names on the panel
   - leadJudgment: {
       author: Name of judge who wrote lead/majority judgment (e.g., "Lord Burrows")
       paragraphRange: e.g., "[1]-[89]"
     }
   - concurringJudgments: Array of {
       author: Judge name
       agreedWith: "lead" or specific judge name
       additionalReasoning: Brief note if they added reasoning
       paragraphRange: e.g., "[90]-[95]"
     }
   - dissentingJudgments: Array of {
       author: Judge name
       keyDisagreement: What they disagreed with
       alternativeRatio: What they would have held
       paragraphRange: e.g., "[96]-[120]"
     }
   - decisionSplit: e.g., "5-0", "4-1", "3-2"
   - reasoningStyle: "formalist"|"functionalist"|"textualist"|"purposive"|"pragmatic"|"conservative"|"progressive"
   - decisionRationale: Summary of overall reasoning (200-300 words)
   - keyConsiderations: Array of key factors considered
   - precedentWeight: "heavy_reliance"|"moderate"|"light"|"minimal"|"precedent_setting"
   - unanimity: true/false for unanimous decision

6. "appealInfo": Appeal tracking (CRITICAL - enables appeal chain analysis):
   - isAppeal: true/false - is this case an appeal from a lower court decision?
   - appealFrom: Citation of lower court decision being appealed (e.g., "[2022] EWHC 1234 (KB)")
   - appealOutcome: "allowed"|"dismissed"|"allowed_in_part"
   - leaveGranted: true/false - was permission to appeal required/granted?

7. "courtHierarchy": Court level for binding precedent analysis:
   - courtLevel: 1=UKSC, 2=EWCA, 3=EWHC, 4=Upper Tribunal, 5=Other
   - jurisdiction: "england_wales"|"scotland"|"northern_ireland"|"uk_wide"
   - bindingScope: Which courts this decision binds (e.g., "All courts below UKSC")

CRITICAL REQUIREMENTS:
- Focus on UK legal concepts and terminology
- Distinguish ratio decidendi from obiter dicta precisely
- Identify statutory interpretation methods used
- Note constitutional/human rights implications
- Capture judicial hierarchy and precedent binding levels
- Use exact UK legal terminology
- Include confidence scores for ALL extractions
- Verify all case citations follow UK format

TEXT TO ANALYZE:
${textChunk}

Return only valid JSON. Be thorough but precise.`;
  }

  /**
   * Get court-specific context and precedent binding levels
   */
  private getCourtContext(court: string): string {
    const courtContexts: { [key: string]: string } = {
      'Supreme Court': '(Highest UK court, decisions binding on all lower courts, final court of appeal)',
      'Court of Appeal (Civil)': '(Appeals from High Court civil cases, decisions binding on lower courts)', 
      'Court of Appeal (Criminal)': '(Appeals from Crown Court criminal cases, decisions binding on lower courts)',
      'High Court (King\'s Bench)': '(Senior civil court, decisions persuasive authority for lower courts)',
      'High Court (Chancery)': '(Commercial and equity matters, decisions persuasive authority)',
      'High Court (Family)': '(Family law matters, decisions persuasive authority)',
      'High Court (Administrative)': '(Judicial review and administrative law, decisions persuasive authority)',
      'Upper Tribunal': '(Statutory appeals tribunal, decisions have limited precedent value)',
      'First-tier Tribunal': '(Initial tribunal decisions, no precedent value)'
    };
    
    return courtContexts[court] || '(Court details not specified)';
  }

  /**
   * Get legal area specific extraction guidance
   */
  private getLegalAreaContext(legalAreas: string[]): string {
    const areaContexts: { [key: string]: string } = {
      'contract': `Focus on: offer/acceptance, consideration, terms (express/implied), breach, remedies, frustration, misrepresentation.
Key statutes: Unfair Contract Terms Act 1977, Sale of Goods Act 1979, Consumer Rights Act 2015.
Common principles: Freedom of contract, good faith, reasonableness.`,

      'tort': `Focus on: duty of care, breach, causation, remoteness, defenses, vicarious liability.
Key cases: Donoghue v Stevenson, Caparo Industries, Fairchild v Glenhaven.
Areas: negligence, nuisance, trespass, defamation, economic torts.`,

      'criminal': `Focus on: actus reus, mens rea, defenses, sentencing, procedure, evidence.
Key statutes: Criminal Justice Act 2003, Police and Criminal Evidence Act 1984.
Principles: presumption of innocence, burden of proof, fair trial rights.`,

      'constitutional': `Focus on: parliamentary sovereignty, rule of law, separation of powers, human rights.
Key statutes: Human Rights Act 1998, Constitutional Reform Act 2005.
Principles: constitutional conventions, judicial review, devolution.`,

      'family': `Focus on: marriage, divorce, children, financial provision, domestic violence.
Key statutes: Children Act 1989, Matrimonial Causes Act 1973, Family Law Act 1996.
Principles: welfare of child paramount, no-fault divorce.`,

      'commercial': `Focus on: business law, corporate governance, insolvency, banking, insurance.
Key statutes: Companies Act 2006, Insolvency Act 1986, Banking Act 2009.
Principles: corporate personality, fiduciary duties, commercial certainty.`,

      'property': `Focus on: land law, landlord/tenant, mortgages, easements, covenants.
Key statutes: Law of Property Act 1925, Land Registration Act 2002.
Principles: legal/equitable interests, registration, overreaching.`,

      'administrative': `Focus on: judicial review, public bodies, procedural fairness, proportionality.
Key cases: Wednesbury, Anisminic, Padfield. Grounds: illegality, irrationality, procedural impropriety.`
    };

    return legalAreas.map(area => areaContexts[area.toLowerCase()] || '').filter(Boolean).join('\n\n') || 
           'General legal analysis - identify specific legal areas and apply relevant principles.';
  }

  /**
   * Create specialized prompt for precedent analysis
   */
  createPrecedentAnalysisPrompt(textChunk: string, case_: UKCourtDecision): string {
    return `SPECIALIZED PRECEDENT ANALYSIS for ${case_.neutralCitation}

You are analyzing case law citations and precedent relationships in UK law. Focus exclusively on:

1. CASE CITATIONS: Extract all references to other cases in format:
   - [Year] Court Level Number (e.g., [2024] UKSC 1, [2023] EWCA Civ 123)
   - Traditional citations (e.g., Smith v Jones [2024] 1 WLR 456)
   - Neutral citations and law reports

2. PRECEDENT RELATIONSHIPS: For each cited case, determine:
   - FOLLOWED: Court applies precedent directly to similar facts
   - DISTINGUISHED: Court explains why precedent doesn't apply due to different facts/law
   - OVERRULED: Higher court explicitly overturns previous decision
   - APPLIED: Court uses precedent's legal principle in new context
   - CONSIDERED: Court examines precedent but doesn't rely on it
   - APPROVED: Court endorses previous decision
   - DISAPPROVED: Court criticizes but doesn't overturn precedent

3. UK PRECEDENT DOCTRINE: Consider binding levels:
   - Supreme Court decisions bind all lower courts
   - Court of Appeal binds High Court and below
   - High Court decisions are persuasive only
   - Same level courts generally don't bind each other (Young v Bristol Aeroplane exceptions)

4. RATIO vs OBITER: Distinguish:
   - Ratio decidendi: Legal reasoning necessary for decision (binding)
   - Obiter dicta: Judicial comments not essential to decision (persuasive only)

TEXT CHUNK TO ANALYZE:
${textChunk}

Return JSON with:
{
  "precedentRelationships": [...],
  "ratioDecidendi": [...],
  "obiterDicta": [...],
  "bindingAnalysis": {...}
}`;
  }

  /**
   * Create prompt for judge behavioral analysis
   */
  createJudgeAnalysisPrompt(textChunk: string, case_: UKCourtDecision): string {
    return `JUDICIAL ANALYSIS for ${case_.neutralCitation}

Analyze the judicial reasoning, style, and decision-making approach in this UK court decision.

JUDICIAL FACTORS TO ANALYZE:
1. REASONING STYLE:
   - Formalist: Strict rule application, limited discretion
   - Functionalist: Focus on practical outcomes and policy
   - Textualist: Literal interpretation of legal texts
   - Purposive: Interpretation based on underlying purpose
   - Pragmatic: Practical, real-world considerations

2. PRECEDENT APPROACH:
   - Heavy reliance: Extensive citation and following of precedent
   - Moderate: Balanced use of precedent and legal principle
   - Light: Limited precedent citation, focus on first principles
   - Precedent-setting: Creating new legal principles

3. JUDICIAL PHILOSOPHY:
   - Conservative: Narrow interpretation, judicial restraint
   - Progressive: Broad interpretation, judicial activism
   - Originalist: Focus on original meaning of laws
   - Living constitution: Evolving interpretation of legal principles

4. UK-SPECIFIC CONSIDERATIONS:
   - Deference to Parliament (parliamentary sovereignty)
   - Human rights balancing under HRA 1998
   - EU law legacy and retained EU law interpretation
   - Common law development vs statutory interpretation
   - Constitutional principles application

5. WRITING STYLE:
   - Technical: Heavy use of legal terminology
   - Accessible: Clear language for broader understanding
   - Scholarly: Academic approach with extensive analysis
   - Practical: Focus on real-world application

JUDGES IN CASE: ${case_.judges?.join(', ') || 'Not specified'}

TEXT TO ANALYZE:
${textChunk}

Return detailed judicial analysis focusing on UK legal tradition and judicial approach.`;
  }

  /**
   * Create enhanced prompt for judge-argument linking
   * Specifically extracts which judge responded to each argument
   */
  createJudgeArgumentLinkingPrompt(textChunk: string, case_: UKCourtDecision): string {
    return `JUDGE-ARGUMENT LINKING EXTRACTION for ${case_.neutralCitation}

You must identify EXACTLY which judge responded to each legal argument and extract their specific response.

CASE CONTEXT:
- Court: ${case_.court}
- Judges: ${case_.judges?.join(', ') || 'Not specified'}
- Parties: Appellant vs Respondent

CRITICAL EXTRACTION REQUIREMENTS:

1. For EACH argument identified, you must determine:
   - Which party made the argument (appellant/respondent/claimant/defendant)
   - Which SPECIFIC judge responded to it (by name)
   - What was the judge's response (accept/reject/distinguish/partial)
   - The judge's exact reasoning

2. JUDGE IDENTIFICATION PATTERNS:
   - Look for: "Lord Justice [Name] said...", "Lady Justice [Name] held..."
   - Look for: "I accept/reject this submission" (identify speaker from context)
   - Look for: "[Judge name]: [numbered paragraphs]"
   - In lead judgments, identify the lead judge
   - Track dissenting judges separately

3. ARGUMENT-RESPONSE MAPPING:
   Map each argument to the judge's response. Example format:
   {
     "arguments": [
       {
         "id": "arg_001",
         "party": "appellant",
         "text": "The appellant submits that section 14...",
         "summary": "Narrow interpretation of statutory provision",
         "type": "statutory_interpretation",
         "judicialResponses": [
           {
             "judgeName": "Lord Justice Bean",
             "responseType": "rejected",
             "reasoning": "I cannot accept this submission. The statutory language is clear...",
             "paragraphRefs": ["45", "46", "47"],
             "precedentsCited": ["[2020] UKSC 15"],
             "isLeadJudgment": true,
             "isDissenting": false
           },
           {
             "judgeName": "Lord Justice Males",
             "responseType": "agreed",
             "reasoning": "I agree with Lord Justice Bean for the reasons he gives.",
             "isLeadJudgment": false,
             "isDissenting": false
           }
         ],
         "outcome": "rejected",
         "confidence": 0.95
       }
     ]
   }

4. SPECIAL CASES:
   - DISSENT: If a judge dissented, mark isDissenting: true and capture their alternative reasoning
   - CONCURRENCE: If a judge agreed but gave additional reasons, capture both
   - PANEL DECISIONS: Track all judges who expressed a view

5. LINKING INDICATORS TO LOOK FOR:
   - "Counsel for the appellant submitted..."  → Party: appellant
   - "I would reject this argument because..." → Judge responding (identify from context)
   - "Lord Reed (with whom Lord Hodge agrees)..." → Multiple judges, one lead
   - "For these reasons I would allow/dismiss the appeal" → Final disposition

TEXT TO ANALYZE:
${textChunk}

Return a JSON object with arguments linked to specific judges. Focus on ACCURACY of judge identification.`;
  }

  /**
   * Create prompt for extracting argument success patterns by judge
   */
  createArgumentSuccessPatternPrompt(textChunk: string, case_: UKCourtDecision): string {
    return `ARGUMENT SUCCESS PATTERN EXTRACTION for ${case_.neutralCitation}

Extract patterns of which argument types succeed or fail with each judge.

CASE CONTEXT:
- Court: ${case_.court}
- Judges: ${case_.judges?.join(', ') || 'Not specified'}

EXTRACTION FOCUS:

1. ARGUMENT TYPE CLASSIFICATION:
   - ratio_decidendi: Core binding legal reasoning
   - obiter_dicta: Non-binding judicial observations
   - statutory_interpretation: Arguments about statute meaning
   - precedent_binding: Arguments that precedent must be followed
   - precedent_distinguished: Arguments distinguishing prior cases
   - proportionality_test: HRA proportionality arguments
   - common_law: Arguments developing common law
   - procedural: Arguments about procedure/evidence
   - factual: Arguments about facts
   - policy: Arguments about policy considerations

2. SUCCESS INDICATORS:
   - "I accept this submission" → ACCEPTED
   - "This argument fails" / "I reject" → REJECTED
   - "This submission succeeds in part" → PARTIALLY_ACCEPTED
   - "I need not decide this point" → RESERVED
   - "I agree with [other judge]" → Follow that judge's decision

3. STRENGTH INDICATORS:
   - "This is clearly right" / "undoubtedly correct" → COMPELLING
   - "I am persuaded that" / "has force" → STRONG
   - "I am inclined to accept" / "on balance" → MODERATE
   - "With some hesitation" / "narrowly" → WEAK

4. OUTPUT FORMAT:
{
  "argumentPatterns": [
    {
      "argumentType": "statutory_interpretation",
      "party": "appellant",
      "outcome": "rejected",
      "respondingJudge": "Lord Justice Underhill",
      "strength": "weak",
      "judicialReasoning": "The natural meaning of the words...",
      "keyFactors": ["plain language", "legislative intent"],
      "confidence": 0.9
    }
  ],
  "judgePatterns": {
    "Lord Justice Underhill": {
      "argumentsAccepted": ["proportionality_test"],
      "argumentsRejected": ["statutory_interpretation"],
      "reasoningStyle": "textualist",
      "preferredPrecedents": ["[2019] UKSC 5"]
    }
  }
}

TEXT TO ANALYZE:
${textChunk}

Return JSON with argument success patterns linked to specific judges.`;
  }

  /**
   * Create validation prompt for checking extraction accuracy
   */
  createValidationPrompt(extraction: any, originalText: string): string {
    return `VALIDATION TASK: Check the accuracy of this legal extraction against the original UK court decision text.

EXTRACTION TO VALIDATE:
${JSON.stringify(extraction, null, 2)}

ORIGINAL TEXT:
${originalText.substring(0, 5000)}...

VALIDATION CRITERIA:
1. ACCURACY: Are all extracted arguments actually present in the text?
2. COMPLETENESS: Are any major arguments missing?
3. UK LEGAL CORRECTNESS: Are legal terms and concepts used correctly?
4. PRECEDENT ACCURACY: Are case citations and relationships correct?
5. CONFIDENCE CALIBRATION: Are confidence scores realistic?

Check each extracted element and provide:
{
  "accuracy": 0.0-1.0,
  "issues": [
    {
      "type": "missing_required_field|invalid_format|inconsistent_data|low_confidence|contradictory_information|incomplete_extraction|legal_inaccuracy",
      "severity": "critical|high|medium|low|info", 
      "description": "Specific issue description",
      "field": "Field name if applicable",
      "suggestion": "How to fix"
    }
  ],
  "recommendations": ["Improvement suggestions"],
  "passedChecks": ["What was extracted correctly"],
  "failedChecks": ["What needs correction"]
}`;
  }
}