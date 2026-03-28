import { parseStringPromise } from 'xml2js';
import { UKCase, UKCourt, CaseParties } from '../scraper/types';
import { Logger } from '../utils/logger';

/**
 * Parser for akomaNtoso XML format from UK National Archives
 *
 * Extracts all required fields for UKCase interface from the official
 * Legal Markup Language format used by caselaw.nationalarchives.gov.uk
 */
export class AkomaNtosoParser {
  private logger = new Logger('AkomaNtosoParser');

  /**
   * Parse akomaNtoso XML content into a UKCase object
   */
  async parse(xmlContent: string, sourceUrl: string): Promise<UKCase> {
    try {
      const parsed = await parseStringPromise(xmlContent, {
        explicitArray: false,
        ignoreAttrs: false,
        attrkey: '$',
        charkey: '_'
      });

      const judgment = parsed.akomaNtoso?.judgment;
      if (!judgment) {
        throw new Error('Invalid akomaNtoso XML: missing judgment element');
      }

      const meta = judgment.meta || {};
      const header = judgment.header || {};
      const body = judgment.judgmentBody || {};

      // Extract all required fields
      const neutralCitation = this.extractCitation(meta);
      const caseName = this.extractCaseName(meta, header);
      const court = this.extractCourt(meta, sourceUrl);
      const judgmentDate = this.extractDate(meta);
      const judges = this.extractJudges(header, meta);
      const parties = this.extractParties(meta, header);
      const casesCited = this.extractCasesCited(header, body);
      const statutesCited = this.extractLegislationCited(header, body);
      const keywords = this.extractKeywords(header);
      const fullText = this.extractFullText(body, header);
      const summary = this.extractSummary(header);

      const ukCase: UKCase = {
        neutralCitation,
        caseName,
        court,
        judgmentDate,
        fullText,
        rawHtml: xmlContent, // Store original XML
        sourceUrl,
        judges,
        parties,
        legalAreas: [], // Will be populated by AI extraction
        statutesCited,
        casesCited,
        keywords,
        summary,
        scrapedAt: new Date()
      };

      this.logger.debug(`Parsed case: ${neutralCitation}`);
      return ukCase;

    } catch (error) {
      this.logger.error(`Failed to parse XML from ${sourceUrl}:`, error);
      throw error;
    }
  }

  /**
   * Extract neutral citation from meta section
   */
  private extractCitation(meta: any): string {
    // Try proprietary uk:cite
    const proprietary = meta.proprietary;
    if (proprietary) {
      const cite = this.findElement(proprietary, 'uk:cite');
      if (cite) return cite;
    }

    // Try identification section
    const identification = meta.identification;
    if (identification?.FRBRWork) {
      const work = identification.FRBRWork;
      // Build from year, court, number
      const uri = work.FRBRuri?.$?.value || work.FRBRthis?.$?.value || '';
      const match = uri.match(/\/(\w+)\/(\w+)?\/(\d{4})\/(\d+)/);
      if (match) {
        const [, courtCode, division, year, number] = match;
        return `[${year}] ${courtCode.toUpperCase()}${division ? ' ' + this.formatDivision(division) : ''} ${number}`;
      }
    }

    return `Unknown-${Date.now()}`;
  }

  /**
   * Extract case name
   */
  private extractCaseName(meta: any, header: any): string {
    // Try FRBRname
    const identification = meta.identification;
    if (identification?.FRBRWork?.FRBRname?.$?.value) {
      return this.cleanText(identification.FRBRWork.FRBRname.$.value);
    }

    // Try header title
    if (header) {
      const title = this.findTextInElement(header, 'docTitle');
      if (title) return this.cleanText(title);
    }

    return 'Unknown Case Name';
  }

  /**
   * Extract court and map to UKCourt enum
   */
  private extractCourt(meta: any, sourceUrl: string): UKCourt {
    const proprietary = meta.proprietary;
    const courtCode = this.findElement(proprietary, 'uk:court')?.toUpperCase() || '';

    // Map court codes to UKCourt enum
    const courtMapping: Record<string, UKCourt> = {
      'UKSC': UKCourt.UKSC,
      'EWCA-CIV': UKCourt.EWCA_CIV,
      'EWCA-CRIM': UKCourt.EWCA_CRIM,
      'EWHC-KB': UKCourt.EWHC_KB,
      'EWHC-CH': UKCourt.EWHC_CH,
      'EWHC-FAM': UKCourt.EWHC_FAM,
      'EWHC-ADMIN': UKCourt.EWHC_ADMIN,
      'UKUT-AAC': UKCourt.UKUT,
      'UKUT': UKCourt.UKUT,
      'UKFTT': UKCourt.UKFTT,
      // Handle variations
      'EWCA CIV': UKCourt.EWCA_CIV,
      'EWCA CRIM': UKCourt.EWCA_CRIM,
    };

    // Try direct mapping
    if (courtMapping[courtCode]) {
      return courtMapping[courtCode];
    }

    // Try partial matching
    for (const [code, court] of Object.entries(courtMapping)) {
      if (courtCode.includes(code.replace('-', ''))) {
        return court;
      }
    }

    // Fallback: try to extract from URL
    if (sourceUrl.includes('/uksc/')) return UKCourt.UKSC;
    if (sourceUrl.includes('/ewca/civ')) return UKCourt.EWCA_CIV;
    if (sourceUrl.includes('/ewca/crim')) return UKCourt.EWCA_CRIM;
    if (sourceUrl.includes('/ewhc/kb')) return UKCourt.EWHC_KB;
    if (sourceUrl.includes('/ewhc/ch')) return UKCourt.EWHC_CH;
    if (sourceUrl.includes('/ewhc/fam')) return UKCourt.EWHC_FAM;
    if (sourceUrl.includes('/ewhc/admin')) return UKCourt.EWHC_ADMIN;
    if (sourceUrl.includes('/ukut/')) return UKCourt.UKUT;
    if (sourceUrl.includes('/ukftt/')) return UKCourt.UKFTT;

    return UKCourt.EWHC_KB; // Default fallback
  }

  /**
   * Extract judgment date
   */
  private extractDate(meta: any): Date {
    // Try proprietary section
    const identification = meta.identification;
    if (identification?.FRBRWork?.FRBRdate?.$?.date) {
      const date = new Date(identification.FRBRWork.FRBRdate.$.date);
      if (!isNaN(date.getTime())) return date;
    }

    // Try lifecycle events
    const lifecycle = meta.lifecycle;
    if (lifecycle?.eventRef) {
      const events = Array.isArray(lifecycle.eventRef) ? lifecycle.eventRef : [lifecycle.eventRef];
      const decision = events.find((e: any) => e.$?.refersTo === '#decision');
      if (decision?.$?.date) {
        const date = new Date(decision.$.date);
        if (!isNaN(date.getTime())) return date;
      }
    }

    return new Date();
  }

  /**
   * Extract judges from header
   */
  private extractJudges(header: any, meta: any): string[] {
    const judges: string[] = [];

    // Extract from header text
    const headerText = this.elementToText(header);

    // UK judge patterns
    const judgePatterns = [
      /Lord\s+(?:Justice\s+)?[A-Z][a-z]+(?:\s+of\s+[A-Z][a-z]+)?/g,
      /Lady\s+(?:Justice\s+)?[A-Z][a-z]+(?:\s+of\s+[A-Z][a-z]+)?/g,
      /(?:Mr|Mrs|Ms)\s+Justice\s+[A-Z][a-z]+/g,
      /Master\s+[A-Z][a-z]+/g,
      /Judge\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?(?:\s+KC|\s+QC)?/g,
      /(?:His|Her)\s+Honour\s+Judge\s+[A-Z][a-z]+/g
    ];

    for (const pattern of judgePatterns) {
      const matches = headerText.match(pattern) || [];
      judges.push(...matches);
    }

    // Try to extract from TLCPerson references in meta
    const references = meta.references;
    if (references?.TLCPerson) {
      const persons = Array.isArray(references.TLCPerson) ? references.TLCPerson : [references.TLCPerson];
      for (const person of persons) {
        const name = person.$?.showAs || person._ || '';
        if (this.isLikelyJudge(name)) {
          judges.push(name);
        }
      }
    }

    // Deduplicate
    return Array.from(new Set(judges.map(j => this.cleanText(j))));
  }

  /**
   * Extract parties from meta references and header
   */
  private extractParties(meta: any, header: any): CaseParties {
    const parties: CaseParties = {};

    // Extract from references
    const references = meta.references;
    if (references) {
      const persons = Array.isArray(references.TLCPerson) ? references.TLCPerson : [references.TLCPerson];
      const roles = Array.isArray(references.TLCRole) ? references.TLCRole : [references.TLCRole];

      // Map roles
      const roleMap = new Map<string, string>();
      for (const role of roles.filter(Boolean)) {
        const eId = role.$?.eId;
        const showAs = role.$?.showAs?.toLowerCase();
        if (eId && showAs) {
          roleMap.set(eId, showAs);
        }
      }

      // Extract party names
      for (const person of persons.filter(Boolean)) {
        const name = person.$?.showAs || '';
        const eId = person.$?.eId || '';

        // Skip if looks like a judge
        if (this.isLikelyJudge(name)) continue;

        // Try to match with role
        const roleEntries = Array.from(roleMap.entries());
        for (const [roleId, roleName] of roleEntries) {
          if (eId.includes(roleId) || roleName === eId) {
            if (roleName.includes('appellant')) parties.appellant = name;
            else if (roleName.includes('respondent')) parties.respondent = name;
            else if (roleName.includes('claimant')) parties.claimant = name;
            else if (roleName.includes('defendant')) parties.defendant = name;
            else if (roleName.includes('applicant')) parties.applicant = name;
          }
        }
      }
    }

    // Fallback: extract from header party elements
    if (header) {
      const partyElements = this.findAllElements(header, 'party');
      for (const party of partyElements) {
        const name = party._ || this.elementToText(party);
        const role = party.$?.as?.replace('#', '')?.toLowerCase() || '';

        if (role.includes('appellant') && !parties.appellant) parties.appellant = this.cleanText(name);
        else if (role.includes('respondent') && !parties.respondent) parties.respondent = this.cleanText(name);
        else if (role.includes('claimant') && !parties.claimant) parties.claimant = this.cleanText(name);
        else if (role.includes('defendant') && !parties.defendant) parties.defendant = this.cleanText(name);
        else if (role.includes('applicant') && !parties.applicant) parties.applicant = this.cleanText(name);
      }
    }

    return parties;
  }

  /**
   * Extract cases cited from header and body
   */
  private extractCasesCited(header: any, body: any): string[] {
    const cases: string[] = [];
    const combinedText = this.elementToText(header) + ' ' + this.elementToText(body);

    // Neutral citation pattern
    const citationPattern = /\[\d{4}\]\s+[A-Z]+(?:\s+(?:Civ|Crim|Ch|KB|Fam|Admin|AAC))?\s*\d+/g;
    const matches = combinedText.match(citationPattern) || [];
    cases.push(...matches);

    // Also extract from ref elements
    const refs = this.findAllElements(body, 'ref');
    for (const ref of refs) {
      const canonical = ref.$?.['uk:canonical'];
      if (canonical && canonical.match(/\[\d{4}\]/)) {
        cases.push(canonical);
      }
    }

    return Array.from(new Set(cases.map(c => this.cleanText(c))));
  }

  /**
   * Extract legislation cited
   */
  private extractLegislationCited(header: any, body: any): string[] {
    const statutes: string[] = [];
    const combinedText = this.elementToText(header) + ' ' + this.elementToText(body);

    // UK statute patterns
    const statutePatterns = [
      /[A-Z][A-Za-z\s]+Act\s+\d{4}/g,
      /\d{4}\s+c\.\s*\d+/g, // Chapter citations
    ];

    for (const pattern of statutePatterns) {
      const matches = combinedText.match(pattern) || [];
      statutes.push(...matches);
    }

    // Extract from ref elements with legislation type
    const refs = this.findAllElements(body, 'ref');
    for (const ref of refs) {
      if (ref.$?.['uk:type'] === 'legislation') {
        const canonical = ref.$?.['uk:canonical'];
        if (canonical) statutes.push(canonical);
      }
    }

    return Array.from(new Set(statutes.map(s => this.cleanText(s))));
  }

  /**
   * Extract keywords from header
   */
  private extractKeywords(header: any): string[] {
    const headerText = this.elementToText(header);

    // Look for KEYWORDS section
    const keywordsMatch = headerText.match(/KEYWORDS?:?\s*([^.]+)/i);
    if (keywordsMatch) {
      return keywordsMatch[1]
        .split(/[,;]/)
        .map(k => this.cleanText(k))
        .filter(k => k.length > 2 && k.length < 50);
    }

    return [];
  }

  /**
   * Extract summary from header
   */
  private extractSummary(header: any): string | undefined {
    const headerText = this.elementToText(header);

    // Look for SUMMARY section
    // Using [\s\S] instead of 's' flag for dotall matching (ES2018+ compatibility)
    const summaryMatch = headerText.match(/SUMMARY[:\s]+([\s\S]{100,1000}?)(?=\n\n|DECISION|JUDGMENT)/i);
    if (summaryMatch) {
      return this.cleanText(summaryMatch[1]);
    }

    return undefined;
  }

  /**
   * Extract full text from judgment body
   */
  private extractFullText(body: any, header: any): string {
    // Get body text
    let text = this.elementToText(body);

    // If body is too short, include header
    if (text.length < 1000) {
      text = this.elementToText(header) + '\n\n' + text;
    }

    return this.cleanText(text);
  }

  // Helper methods

  private findElement(obj: any, tagName: string): string | null {
    if (!obj) return null;

    // Handle namespace prefix
    const localName = tagName.includes(':') ? tagName.split(':')[1] : tagName;

    // Direct property
    if (obj[tagName]) {
      return typeof obj[tagName] === 'string' ? obj[tagName] : obj[tagName]._ || obj[tagName];
    }

    // Without namespace
    if (obj[localName]) {
      return typeof obj[localName] === 'string' ? obj[localName] : obj[localName]._ || obj[localName];
    }

    // Recursive search
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === 'object' && obj[key] !== null) {
        const found = this.findElement(obj[key], tagName);
        if (found) return found;
      }
    }

    return null;
  }

  private findTextInElement(obj: any, tagName: string): string | null {
    const element = this.findElement(obj, tagName);
    if (element) {
      return typeof element === 'string' ? element : this.elementToText(element);
    }
    return null;
  }

  private findAllElements(obj: any, tagName: string, results: any[] = []): any[] {
    if (!obj || typeof obj !== 'object') return results;

    if (obj[tagName]) {
      const items = Array.isArray(obj[tagName]) ? obj[tagName] : [obj[tagName]];
      results.push(...items);
    }

    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === 'object' && obj[key] !== null && key !== '$') {
        this.findAllElements(obj[key], tagName, results);
      }
    }

    return results;
  }

  private elementToText(obj: any): string {
    if (!obj) return '';
    if (typeof obj === 'string') return obj;
    if (obj._) return obj._;

    let text = '';
    for (const key of Object.keys(obj)) {
      if (key === '$') continue; // Skip attributes
      const value = obj[key];
      if (Array.isArray(value)) {
        text += value.map(v => this.elementToText(v)).join(' ');
      } else if (typeof value === 'object') {
        text += this.elementToText(value);
      } else if (typeof value === 'string') {
        text += value + ' ';
      }
    }

    return text;
  }

  private cleanText(text: string): string {
    return text
      .replace(/\s+/g, ' ')
      .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '') // Remove non-printable chars
      .trim();
  }

  private formatDivision(division: string): string {
    const divisionMap: Record<string, string> = {
      'civ': 'Civ',
      'crim': 'Crim',
      'ch': 'Ch',
      'kb': 'KB',
      'fam': 'Fam',
      'admin': 'Admin',
      'aac': 'AAC'
    };
    return divisionMap[division.toLowerCase()] || division;
  }

  private isLikelyJudge(name: string): boolean {
    const judgeIndicators = [
      /^Lord\s/i,
      /^Lady\s/i,
      /Justice/i,
      /Master\s/i,
      /Judge\s/i,
      /\sJJ?$/,
      /\sLJ$/,
      /KC$/,
      /QC$/
    ];
    return judgeIndicators.some(pattern => pattern.test(name));
  }
}
